import {
  readWslSkillDiscoveryObservation,
  projectWslSkillDiscovery,
  type WslSkillDiscoveryObservation
} from './skill-discovery-wsl-observation'
import { posix as pathPosix } from 'node:path'
import type { SkillDiscoveryResult, SkillSourceKind } from '#shared/skills/discovery/skills'
import { quotePosixShell as quoteShellString } from '#shared/shell/launch/shell-argument-quoting'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { buildSkillDiscoverySources, type SkillScanRoot } from './skill-discovery-sources'
import { taskFolderMemberRepoPaths } from './task-folder-skill-discovery'
import { rootMayContainSourceKind } from './skill-discovery-source-filter'
import {
  applyWslClaudePluginManifestNames,
  discoverClaudePluginSkillSourcesInWsl
} from './claude-plugin-skill-sources-wsl'
import { MAX_MARKDOWN_BYTES } from './skill-discovery-summary'
import { WSL_FOLDER_HASHES_SCRIPT } from '../filesystem/skill-folder-digest'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import {
  CLAUDE_SYNC_SCRATCH_DIRECTORY_NAMES,
  CODEX_PLUGIN_STAGING_FIND_TEST,
  SKILL_STAGING_GLOB
} from '../filesystem/skill-transaction-staging-names'
import { CODEX_PLUGIN_CACHE_ROOT } from './skill-root-file-walk'
import { skillFileMaxDepth } from '#shared/skills/discovery/skill-discovery-depth'
import { bundledSkillNames } from '#shared/skills/bundled/bundled-skill-names'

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
    'sent_file=$2',
    'shift 2',
    "nl='",
    "'",
    // Sent paths live in shell variables named by device and inode, so a lookup starts no process.
    // Hard links share a name, so the path must match too; any miss only sends the text again.
    'sent_before() {',
    '  [ -n "$file_key" ] || return 1',
    '  eval "[ \\"\\${sent_$file_key-}\\" = \\"\\$1\\" ]"',
    '}',
    'remember_sent() {',
    '  [ -n "$file_key" ] || return 0',
    '  eval "sent_$file_key=\\$1"',
    '  [ -n "$sent_file" ] || return 0',
    // A path with a newline can't be one line of the sent list, so later batches send it again.
    '  case $1 in *"$nl"*) return 0 ;; esac',
    `  printf '%s %s\\n' "$file_key" "$1" >> "$sent_file"`,
    '}',
    // Earlier batches ran in other shells; load what they sent.
    'if [ -s "$sent_file" ]; then',
    '  set -f',
    '  IFS=$nl',
    '  for sent_line in $(cat -- "$sent_file"); do',
    '    eval "sent_${sent_line%% *}=\\${sent_line#* }"',
    '  done',
    '  unset IFS',
    '  set +f',
    'fi',
    ...nameFilterHelpers,
    'for skill_file do',
    '  directory_path=${skill_file%/*}',
    ...nameFilterBody,
    // No `--`: busybox realpath takes no options, and find paths always start with the absolute root.
    `  canonical_path=$(realpath "$skill_file" 2>/dev/null || printf '%s' "$skill_file")`,
    `  file_stats=$(stat -c '%Y %d_%i' -- "$skill_file" "$canonical_path" 2>/dev/null || true)`,
    '  updated_at=${file_stats%% *}',
    // The second line is the link target's; its absence leaves no key.
    '  case $file_stats in *"$nl"*) file_key=${file_stats##* } ;; *) file_key=\'\' ;; esac',
    "  case $file_key in *[!0-9_]*) file_key='' ;; esac",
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

/** Emits one H record, the files of every claude.ai account's skills and their hashes, once two accounts exist. */
function buildSyncedHashLines(roots: readonly SkillScanRoot[]): string[] {
  const syncedPaths = roots
    .filter((root) => root.providers.includes('claude'))
    .map((root) => quoteShellString(pathPosix.join(root.path, 'synced')))
  if (syncedPaths.length === 0) {
    return []
  }
  return [
    'set --',
    `for account in ${syncedPaths.map((path) => `${path}/*/`).join(' ')}; do`,
    '  [ ! -d "$account" ] || set -- "$@" "${account%/}"',
    'done',
    'if [ "$#" -gt 1 ]; then',
    WSL_FOLDER_HASHES_SCRIPT,
    'fi',
    'exit 0'
  ]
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
    // Without a temp file every copy is sent; the parser still reads each row.
    "sent_file=$(mktemp 2>/dev/null) || sent_file=''",
    `trap '[ -z "$sent_file" ] || rm -f -- "$sent_file"' EXIT`,
    'scan_root() {',
    '  root_index=$1',
    '  root_path=$2',
    '  max_depth=$3',
    '  shift 3',
    '  if [ ! -d "$root_path" ]; then',
    `    printf '%s\\0%s\\0%s\\0' R "$root_index" 0`,
    '    return 0',
    '  fi',
    `  printf '%s\\0%s\\0%s\\0' R "$root_index" 1`,
    // BusyBox find never runs a batched -exec nested in parentheses, so it stays top-level.
    `  find -L "$root_path" -mindepth 1 -maxdepth "$max_depth" \\( -name '${SKILL_STAGING_GLOB}' -o ${claudeScratchPrune} "$@" \\) -prune -o -type f -name 'SKILL.md' -exec /bin/sh -c "$emit_skill_records" sh "$root_index" "$sent_file" {} + 2>/dev/null`,
    // An unreadable subtree makes find exit nonzero; the rows it reached still stand.
    '  return 0',
    '}'
  ]
  roots.forEach((root, index) => {
    const maxDepth = skillFileMaxDepth(root.sourceKind)
    // Like the native walk, only the first two levels: deeper names belong to real plugins.
    const deeper = `${root.path.replace(/\/$/u, '').replace(/[\\*?[]/gu, '\\$&')}/*/*/*`
    const codexPrune = CODEX_PLUGIN_CACHE_ROOT.test(root.path)
      ? ` -o ${CODEX_PLUGIN_STAGING_FIND_TEST} ! -path ${quoteShellString(deeper)}`
      : ''
    lines.push(`scan_root ${index} ${quoteShellString(root.path)} ${maxDepth}${codexPrune}`)
  })
  lines.push(...buildSyncedHashLines(roots))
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
  // Nonzero/timeout must throw: empty stdout would parse as zero installed skills.
  if (result.code !== 0 || result.timedOut) {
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
  const taskFolderRepoPaths = await readTaskFolderMemberRepoPathsInWsl(args.distro, cwd)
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
    taskFolderRepoPaths,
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

async function readTaskFolderMemberRepoPathsInWsl(
  distro: string,
  taskRoot: string
): Promise<string[]> {
  const result = await runWslProcess({
    distro,
    loginPath: 'none',
    script: `cat -- ${quoteShellString(pathPosix.join(taskRoot, '.orca-task-folder.json'))}`,
    shell: 'sh',
    timeoutMs: WSL_SCAN_TIMEOUT_MS,
    maxOutputBytes: 1024 * 1024
  }).catch(() => null)
  if (!result || result.code !== 0 || result.timedOut) {
    return []
  }
  try {
    return taskFolderMemberRepoPaths(JSON.parse(result.stdout))
  } catch {
    return []
  }
}
