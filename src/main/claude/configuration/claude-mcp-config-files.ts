import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { asPlainRecord, isPlainRecord } from '#shared/validation/plain-record'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { toClaudeTrustKey } from './claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from './claude-folder-trust-file-async'
import { resolveClaudeGitTrustRoot } from './claude-git-trust-root'
import { claudeManagedMcpFile } from './claude-managed-settings-file'

// Parsing blocks the main process, and a workspace controls its own file.
const MAX_PROJECT_CONFIG_BYTES = 256 * 1024
const MAX_USER_CONFIG_BYTES = 2 * 1024 * 1024

type ClaudeMcpConfig = Record<string, unknown>

const pathStyle = () => (process.platform === 'win32' ? 'win32' : 'posix')

/** Empty when the file is absent; null when it exists but cannot be read. */
async function readConfig(path: string, maxBytes: number): Promise<ClaudeMcpConfig | null> {
  try {
    const { handle, stats } = await openLocalRegularFile(path)
    try {
      const bytes = await readLocalFileBounded(handle, maxBytes, stats.size)
      return asPlainRecord(parseJsonWithoutByteOrderMark(bytes.toString('utf8')))
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (asPlainRecord(error)?.code === 'ENOENT') {
      return {}
    }
    return null
  }
}

export async function readClaudeUserMcpConfig(
  cwd: string,
  env: NodeJS.ProcessEnv
): Promise<ClaudeMcpConfig | null> {
  const style = pathStyle()
  const homeDir =
    readEnvironmentVariable(env, style === 'win32' ? 'USERPROFILE' : 'HOME', process.platform) ||
    homedir()
  const path = await resolveClaudeGlobalConfigFileAsync({ env, homeDir, style, cwd })
  return readConfig(path, MAX_USER_CONFIG_BYTES)
}

/** The user config's section for `cwd`, which holds its local servers. */
export async function claudeFolderMcpConfig(config: ClaudeMcpConfig | null, cwd: string) {
  // Claude keys disabled and local servers to the main checkout, also for linked worktrees.
  const projectRoot =
    (await resolveClaudeGitTrustRoot(cwd)) ?? (await realpath(cwd).catch(() => cwd))
  return asPlainRecord(
    asPlainRecord(config?.projects)?.[toClaudeTrustKey(projectRoot, pathStyle())]
  )
}

export const readClaudeProjectMcpConfig = (folder: string) =>
  readConfig(join(folder, '.mcp.json'), MAX_PROJECT_CONFIG_BYTES)

/** Claude loads a plugin's .mcp.json first, then applies manifest entries in order. */
export async function readClaudePluginMcpServers(folder: string): Promise<ClaudeMcpConfig | null> {
  const [config, manifest] = await Promise.all([
    readClaudeProjectMcpConfig(folder),
    readConfig(join(folder, '.claude-plugin', 'plugin.json'), MAX_PROJECT_CONFIG_BYTES)
  ])
  if (!config || !manifest) {
    return null
  }
  const servers = asPlainRecord(config.mcpServers) ?? config
  const declared = manifest.mcpServers
  if (declared === undefined || declared === './.mcp.json') {
    return servers
  }
  const entries: unknown[] = Array.isArray(declared) ? declared : [declared]
  // A referenced file or bundle could override any server. Don't follow plugin-supplied paths.
  if (!entries.every(isPlainRecord)) {
    return null
  }
  return Object.fromEntries([servers, ...entries].flatMap((entry) => Object.entries(entry)))
}

/** Claude also loads each parent folder's `.mcp.json`; for one name the nearest file wins. */
export async function readClaudeProjectMcpServers(cwd: string): Promise<ClaudeMcpConfig> {
  let servers: ClaudeMcpConfig = {}
  let folder = await realpath(cwd).catch(() => cwd)
  for (;;) {
    const config = await readClaudeProjectMcpConfig(folder)
    if (!config) {
      return servers
    }
    servers = { ...asPlainRecord(config.mcpServers), ...servers }
    const parent = dirname(folder)
    if (parent === folder) {
      return servers
    }
    folder = parent
  }
}

export const readClaudeManagedMcpConfig = () =>
  readConfig(claudeManagedMcpFile(), MAX_USER_CONFIG_BYTES)
