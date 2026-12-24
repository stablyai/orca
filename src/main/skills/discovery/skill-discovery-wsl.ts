import {
  readWslSkillDiscoveryObservation,
  projectWslSkillDiscovery,
  type WslSkillDiscoveryObservation
} from './skill-discovery-wsl-observation'
import { posix as pathPosix } from 'node:path'
import type { SkillDiscoveryResult, SkillSourceKind } from '../../../shared/skills/discovery/skills'
import { quotePosixShell as quoteShellString } from '../../../shared/shell/launch/shell-argument-quoting'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { buildSkillDiscoverySources, type SkillScanRoot } from './skill-discovery-sources'
import { rootMayContainSourceKind } from './skill-discovery-source-filter'
import {
  applyWslClaudePluginManifestNames,
  discoverClaudePluginSkillSourcesInWsl
} from './claude-plugin-skill-sources-wsl'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import {
  CLAUDE_SYNC_SCRATCH_DIRECTORY_NAMES,
  SKILL_STAGING_GLOB
} from '../filesystem/skill-transaction-staging-names'
import { skillFileMaxDepth } from '../../../shared/skills/discovery/skill-discovery-depth'
import { bundledSkillNames } from '../../../shared/skills/bundled/bundled-skill-names'

const MAX_MARKDOWN_BYTES = 256 * 1024
const WSL_SCAN_TIMEOUT_MS = 10_000
const WSL_SCAN_MAX_OUTPUT_BYTES = 128 * 1024 * 1024

// Reads a SKILL.md frontmatter `name:`; prints it only when known (ASCII, non-empty, closed block).
const FRONTMATTER_NAME_AWK = String.raw`NR == 1 {
  sub(/\r$/, "")
  sub(/^\357\273\277/, "")
  if ($0 !~ /^---[ \t\f\v]*$/) exit
  next
}
{ sub(/\r$/, "") }
/^---[ \t\f\v]*$/ { if (known) print name; exit }
/^name:/ {
  value = $0
  sub(/^name:[ \t\f\v]*/, "", value)
  sub(/[ \t\f\v]+$/, "", value)
  known = 0
  if (value == "" || value == "|" || value == "|-" || value == ">" || value == ">-") next
  quote = substr(value, 1, 1)
  if (quote == "\"" || quote == "\047") {
    if (length(value) == 1) next
    if (substr(value, length(value), 1) == quote) value = substr(value, 2, length(value) - 2)
  }
  sub(/^[ \t\f\v]+/, "", value)
  sub(/[ \t\f\v]+$/, "", value)
  if (value == "" || value ~ /[^ -~]/) next
  name = value
  known = 1
}`

/** Emits one S record per SKILL.md path in "$@"; run by `find -exec` so paths need no NUL reads. */
function buildSkillRecordEmitter(names: readonly string[] | undefined): string {
  const normalizedNames = names
    ?.flatMap((name) => bundledSkillNames(name.trim().toLowerCase()))
    .filter(Boolean)
  const nameFilterHelpers: string[] = []
  const nameFilterBody: string[] = []
  if (normalizedNames?.length) {
    const asciiNames = [...new Set(normalizedNames.filter((name) => /^[\x20-\x7e]+$/.test(name)))]
    const matchBody = asciiNames.length
      ? [
          '  case "$normalized_name" in',
          `    ${asciiNames.map(quoteShellString).join('|')}) return 0 ;;`,
          '    *) return 1 ;;',
          '  esac'
        ]
      : ['  return 1']
    nameFilterHelpers.push(
      'is_ascii_name() {',
      '  case $1 in *[!\\ -~]*) return 1 ;; esac',
      '  return 0',
      '}',
      'matches_requested_name() {',
      // Under LC_ALL=C only A-Z changes; skip the subshell when there is none.
      "  case $1 in *[A-Z]*) normalized_name=$(printf '%s' \"$1\" | tr 'A-Z' 'a-z') ;; *) normalized_name=$1 ;; esac",
      "  while :; do case $normalized_name in ' '*) normalized_name=${normalized_name#?} ;; *) break ;; esac; done",
      "  while :; do case $normalized_name in *' ') normalized_name=${normalized_name%?} ;; *) break ;; esac; done",
      ...matchBody,
      '}',
      `frontmatter_name_awk=${quoteShellString(FRONTMATTER_NAME_AWK)}`
    )
    nameFilterBody.push(
      '  directory_name=${directory_path##*/}',
      '  if is_ascii_name "$directory_name" && ! matches_requested_name "$directory_name"; then',
      `    metadata_name=$(head -c ${MAX_MARKDOWN_BYTES} -- "$skill_file" 2>/dev/null | awk "$frontmatter_name_awk")`,
      '    if [ -n "$metadata_name" ]; then',
      '      matches_requested_name "$metadata_name" || continue',
      '    fi',
      '  fi'
    )
  }
  return [
    'LC_ALL=C',
    'export LC_ALL',
    '(set -o pipefail) 2>/dev/null && set -o pipefail',
    'root_index=$1',
    'dedupe=$2',
    'shift 2',
    "nl='",
    "'",
    // Newline paths bypass the line protocol and always carry text.
    'sent_before() {',
    '  [ "$dedupe" = 1 ] || return 1',
    '  case $1 in *"$nl"*) return 1 ;; esac',
    '  printf "?%s\\n" "$1" >&3 && IFS= read -r answer <&4 && [ "$answer" = 1 ]',
    '}',
    'remember_sent() {',
    '  [ "$dedupe" = 1 ] || return 0',
    '  case $1 in *"$nl"*) return 0 ;; esac',
    `  printf '+%s\\n' "$1" >&3`,
    '}',
    ...nameFilterHelpers,
    'for skill_file do',
    '  directory_path=${skill_file%/*}',
    ...nameFilterBody,
    // No `--`: busybox realpath takes no options, and find paths always start with the absolute root.
    `  canonical_path=$(realpath "$skill_file" 2>/dev/null || printf '%s' "$skill_file")`,
    `  updated_at=$(stat -c '%Y' -- "$skill_file" 2>/dev/null || true)`,
    // Roots often link one library: send each file's text once, and empty text for repeats.
    '  if sent_before "$canonical_path"; then',
    "    encoded_markdown=''",
    '  else',
    '    [ -r "$skill_file" ] || continue',
    `    encoded_markdown=$(head -c ${MAX_MARKDOWN_BYTES} -- "$skill_file" 2>/dev/null | base64 | tr -d '\\n') || continue`,
    '    remember_sent "$canonical_path"',
    '  fi',
    `  printf '%s\\0%s\\0%s\\0%s\\0%s\\0' S "$root_index" "$skill_file" "$canonical_path" "$updated_at"`,
    `  printf '%s' "$encoded_markdown"`,
    `  printf '\\0'`,
    'done',
    'exit 0'
  ].join('\n')
}

/** POSIX sh: minimal distros (e.g. Alpine) ship no Bash. */
export function buildWslSkillDiscoveryCommand(
  roots: readonly SkillScanRoot[],
  names?: readonly string[]
): string {
  const claudeScratchPrune = CLAUDE_SYNC_SCRATCH_DIRECTORY_NAMES.map(
    (name) => `-name '${name}'`
  ).join(' -o ')
  const lines = [
    'set -u',
    `emit_skill_records=${quoteShellString(buildSkillRecordEmitter(names))}`,
    'scan_root() {',
    '  root_index=$1',
    '  root_path=$2',
    '  max_depth=$3',
    '  if [ ! -d "$root_path" ]; then',
    `    printf '%s\\0%s\\0%s\\0' R "$root_index" 0`,
    '    return 0',
    '  fi',
    `  printf '%s\\0%s\\0%s\\0' R "$root_index" 1`,
    // BusyBox find never runs a batched -exec nested in parentheses, so it stays top-level.
    `  find -L "$root_path" -mindepth 1 -maxdepth "$max_depth" \\( -name '${SKILL_STAGING_GLOB}' -o ${claudeScratchPrune} \\) -prune -o -type f -name 'SKILL.md' -exec /bin/sh -c "$emit_skill_records" sh "$root_index" "$dedupe" {} + 2>/dev/null`,
    // An unreadable subtree makes find exit nonzero; the rows it reached still stand.
    '  return 0',
    '}',
    'scan_all() {',
    '  dedupe=$1'
  ]
  roots.forEach((root, index) => {
    const maxDepth = skillFileMaxDepth(root.sourceKind)
    lines.push(`  scan_root ${index} ${quoteShellString(root.path)} ${maxDepth}`)
  })
  lines.push(
    '}',
    // One index across serial find batches. FD 3 carries queries/commits, FD 4 replies.
    "index_dir=$(mktemp -d 2>/dev/null) || index_dir=''",
    'if [ -n "$index_dir" ]; then',
    `  trap 'rm -f -- "$index_dir/requests"; rmdir -- "$index_dir"' EXIT`,
    '  if command -v awk >/dev/null && mkfifo "$index_dir/requests" 2>/dev/null; then',
    // mawk otherwise buffers pipe input until it fills a block.
    `    LC_ALL=C awk -W interactive '`,
    '      BEGIN { print "ready"; fflush() }',
    '      /^\\+/ { sent[substr($0, 2)] = 1; next }',
    '      { print (substr($0, 2) in sent) ? 1 : 0; fflush() }',
    `    ' <"$index_dir/requests" 2>/dev/null | {`,
    '      if IFS= read -r ready && [ "$ready" = ready ]; then',
    '        scan_all 1',
    '        printf "?done\\n" >&3 && IFS= read -r answer <&4',
    '      else',
    '        scan_all 0',
    '      fi',
    '    } 3>"$index_dir/requests" 4<&0',
    '    exit $?',
    '  fi',
    'fi',
    'scan_all 0'
  )
  return lines.join('\n')
}

async function executeWslSkillDiscovery(distro: string, script: string): Promise<string> {
  const result = await runWslProcess({
    distro,
    // 'none': find/base64/head/printf/stat over $HOME roots, no bare tool.
    loginPath: 'none',
    script,
    shell: 'sh',

    timeoutMs: WSL_SCAN_TIMEOUT_MS,
    maxOutputBytes: WSL_SCAN_MAX_OUTPUT_BYTES
  })
  // A truncated prefix can parse as a complete but smaller inventory.
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error('skill-discovery-wsl-scan-failed')
  }
  return result.stdout
}

type WslSkillDiscoveryArgs = {
  distro: string
  homeDir: string
  cwd?: string
  names?: string[]
  sourceKinds?: SkillSourceKind[]
  providerRootOverrides?: SkillProviderRootOverrides
}

export async function discoverSkillsInWsl(
  args: WslSkillDiscoveryArgs
): Promise<SkillDiscoveryResult> {
  return projectWslSkillDiscovery(
    await discoverSkillObservationInWsl(args),
    args.sourceKinds,
    args.names
  )
}

export async function discoverSkillObservationInWsl(
  args: WslSkillDiscoveryArgs
): Promise<WslSkillDiscoveryObservation> {
  // Optional plugin metadata needs a separate WSL boot before scan roots resolve; failure must not abort mandatory home/repo discovery.
  const cwd = args.cwd ?? args.homeDir
  let pluginRoots: SkillScanRoot[] = []
  if (!args.sourceKinds?.length || args.sourceKinds.includes('plugin')) {
    try {
      pluginRoots = await discoverClaudePluginSkillSourcesInWsl({ ...args, cwd })
    } catch {
      pluginRoots = []
    }
  }
  const roots = buildSkillDiscoverySources({
    homeDir: args.homeDir,
    cwd,
    repos: [],
    includeCwd: true,
    pathApi: pathPosix,
    providerRootOverrides: args.providerRootOverrides
  }).filter((root) => rootMayContainSourceKind(root, args.sourceKinds))
  // Keep enumeration, metadata and path identity in the distro; UNC applies Windows casing/symlink rules.
  // Manifest names affect projection only. Keep the 5s read within the 10s scan window.
  const [output, namedPlugins] = await Promise.all([
    executeWslSkillDiscovery(
      args.distro,
      buildWslSkillDiscoveryCommand([...roots, ...pluginRoots], args.names)
    ),
    applyWslClaudePluginManifestNames(args.distro, pluginRoots)
  ])
  return readWslSkillDiscoveryObservation(output, [...roots, ...namedPlugins])
}
