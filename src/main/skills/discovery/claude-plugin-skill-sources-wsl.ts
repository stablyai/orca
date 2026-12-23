import { posix as pathPosix } from 'node:path'
import { quotePosixShell as quoteShellString } from '../../../shared/shell/launch/shell-argument-quoting'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import {
  applyClaudePluginManifestContent,
  getClaudePluginMetadataPaths,
  resolveClaudeConfigDir,
  resolveClaudePluginSkillInstalls,
  type ClaudePluginMetadata
} from './claude-plugin-skill-sources'
import type { SkillScanRoot } from './skill-discovery-sources'

const MAX_PLUGIN_METADATA_BYTES = 4 * 1024 * 1024
const WSL_METADATA_TIMEOUT_MS = 5_000
const WSL_METADATA_MAX_OUTPUT_BYTES = 32 * 1024 * 1024

export function buildWslClaudePluginMetadataCommand(paths: readonly string[]): string {
  const lines = [
    'set -u',
    '(set -o pipefail) 2>/dev/null && set -o pipefail',
    'read_metadata() {',
    '  metadata_index=$1',
    '  metadata_path=$2',
    `  metadata_size=$(stat -L -c '%s' -- "$metadata_path" 2>/dev/null || true)`,
    // Readable first: without pipefail an unreadable file would answer as empty metadata.
    `  if [ -z "$metadata_size" ] || [ "$metadata_size" -gt ${MAX_PLUGIN_METADATA_BYTES} ] || [ ! -r "$metadata_path" ]; then`,
    `    printf '%s\\0%s\\0%s\\0\\0' F "$metadata_index" 0`,
    '    return',
    '  fi',
    `  encoded_metadata=$(base64 < "$metadata_path" | tr -d '\\n') || { printf '%s\\0%s\\0%s\\0\\0' F "$metadata_index" 0; return; }`,
    `  printf '%s\\0%s\\0%s\\0%s\\0' F "$metadata_index" 1 "$encoded_metadata"`,
    '}'
  ]
  paths.forEach((pathValue, index) => {
    lines.push(`read_metadata ${index} ${quoteShellString(pathValue)}`)
  })
  return lines.join('\n')
}

export function parseWslClaudePluginMetadataOutput(
  output: string,
  fileCount: number
): (string | null)[] {
  const contents = Array<string | null>(fileCount).fill(null)
  const fields = output.split('\0')
  let index = 0
  while (index < fields.length && fields[index]) {
    const kind = fields[index++]
    const fileIndex = Number.parseInt(fields[index++] ?? '', 10)
    const exists = fields[index++] === '1'
    const encoded = fields[index++]
    if (kind !== 'F' || !Number.isInteger(fileIndex) || fileIndex < 0 || fileIndex >= fileCount) {
      throw new Error('WSL Claude plugin metadata returned an invalid response.')
    }
    if (exists && encoded !== undefined) {
      contents[fileIndex] = Buffer.from(encoded, 'base64').toString('utf8')
    }
  }
  return contents
}

async function executeWslMetadataRead(distro: string, script: string): Promise<string> {
  const result = await runWslProcess({
    distro,
    // Metadata needs no login PATH; probing can consume 4s of the 5s budget before a 4MB read.
    loginPath: 'none',
    script,
    // POSIX sh: minimal distros (e.g. Alpine) ship no Bash.
    shell: 'sh',

    timeoutMs: WSL_METADATA_TIMEOUT_MS,
    maxOutputBytes: WSL_METADATA_MAX_OUTPUT_BYTES
  })
  // Truncated-but-well-formed output would otherwise parse as real metadata.
  if (result.code !== 0 || result.timedOut) {
    throw new Error('claude-plugin-skill-sources-wsl-read-failed')
  }
  return result.stdout
}

export async function discoverClaudePluginSkillSourcesInWsl(args: {
  distro: string
  homeDir: string
  cwd: string
  providerRootOverrides?: SkillProviderRootOverrides
  /** Callers that only need root paths skip the second distro read. */
  includeManifestNames?: boolean
}): Promise<SkillScanRoot[]> {
  const paths = getClaudePluginMetadataPaths(
    resolveClaudeConfigDir(args.homeDir, args.providerRootOverrides?.claude, pathPosix),
    args.cwd,
    pathPosix
  )
  const orderedPaths = [paths.installedPlugins, ...paths.settings]
  // Read plugin metadata inside its distro; UNC access could apply Windows path semantics.
  const output = await executeWslMetadataRead(
    args.distro,
    buildWslClaudePluginMetadataCommand(orderedPaths)
  )
  const [installedPlugins, ...settings] = parseWslClaudePluginMetadataOutput(
    output,
    orderedPaths.length
  )
  const metadata: ClaudePluginMetadata = { installedPlugins, settings }
  const installs = resolveClaudePluginSkillInstalls({ metadata, cwd: args.cwd, pathApi: pathPosix })
  if (args.includeManifestNames === false || installs.length === 0) {
    return installs.map(({ root }) => root)
  }
  const manifestPaths = installs.map(({ installPath }) =>
    pathPosix.join(installPath, '.claude-plugin', 'plugin.json')
  )
  try {
    const manifestOutput = await executeWslMetadataRead(
      args.distro,
      buildWslClaudePluginMetadataCommand(manifestPaths)
    )
    const manifests = parseWslClaudePluginMetadataOutput(manifestOutput, manifestPaths.length)
    return installs.map(({ root }, index) =>
      applyClaudePluginManifestContent(root, manifests[index] ?? null)
    )
  } catch {
    // Names only label the roots, so a failed read must not drop the plugins' skills.
    return installs.map(({ root }) => root)
  }
}
