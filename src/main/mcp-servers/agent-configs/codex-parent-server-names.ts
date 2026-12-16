import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { agentMcpConfigEntryDisabled } from '../../../shared/mcp/agent-mcp-config-entry'
import {
  parseAgentMcpConfigText,
  valueAtKeyPath,
  type AgentMcpConfigName
} from './agent-mcp-config-read'

async function readRegularFile(path: string, limit: number): Promise<string | null> {
  if (!(await lstat(path)).isFile()) {
    return null
  }
  const { buffer } = await readNodeFileWithinLimit(path, limit, { regularFileOnly: true })
  return buffer.toString('utf8')
}

// A linked checkout can inherit the main checkout's trust only with a matching Git registration.
async function trustedMainCheckout(
  root: string,
  trustLevel: (dir: string) => unknown
): Promise<boolean> {
  const marker = await readRegularFile(join(root, '.git'), 4096)
  const pointer = marker && parseGitdirMarkerPayload(marker)
  if (!pointer) {
    return false
  }
  const admin = resolve(root, pointer)
  const registrations = dirname(admin)
  const common = dirname(registrations)
  if (
    basename(registrations) !== 'worktrees' ||
    basename(common) !== '.git' ||
    trustLevel(dirname(common)) !== 'trusted' ||
    (await realpath(admin)) !== admin
  ) {
    return false
  }
  const [backlink, commonDir] = await Promise.all(
    ['gitdir', 'commondir'].map((name) => readRegularFile(join(admin, name), 4096))
  )
  return (
    !!backlink &&
    !!commonDir &&
    resolve(admin, backlink.trim()) === join(root, '.git') &&
    resolve(admin, commonDir.trim()) === common
  )
}

async function parentServers(dir: string): Promise<AgentMcpConfigName[]> {
  const folder = join(dir, '.codex')
  if (!(await lstat(folder)).isDirectory()) {
    return []
  }
  const text = await readRegularFile(join(folder, 'config.toml'), 1024 * 1024)
  const servers = text && parseAgentMcpConfigText(text, 'toml')?.mcp_servers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return []
  }
  return Object.entries(servers).flatMap(([name, entry]): AgentMcpConfigName[] => {
    // A project may set only enabled or tool filters, relying on Orca to provide its transport.
    const transport = valueAtKeyPath(entry, ['command']) ?? valueAtKeyPath(entry, ['url'])
    if (typeof transport !== 'string' || !transport.trim()) {
      return []
    }
    return [{ name, scope: 'project', disabled: agentMcpConfigEntryDisabled(entry, 'codex-toml') }]
  })
}

async function markerAt(dir: string): Promise<'checkout' | 'linked' | 'unknown' | null> {
  try {
    const path = join(dir, '.git')
    const marker = await lstat(path)
    if (marker.isFile()) {
      return 'linked'
    }
    if (marker.isDirectory() && (await lstat(join(path, 'HEAD'))).isFile()) {
      return 'checkout'
    }
    return 'unknown'
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
  return null
}

export async function codexParentServerNames(
  config: Record<string, unknown>,
  checkout: string,
  cwd: string
): Promise<AgentMcpConfigName[]> {
  const markers = config.project_root_markers
  if (
    !config.projects ||
    config.profile !== undefined ||
    (markers !== undefined &&
      !(Array.isArray(markers) && markers.length === 1 && markers[0] === '.git')) ||
    !isAbsolute(cwd) ||
    !isAbsolute(checkout) ||
    !relativePathInsideRoot(checkout, cwd)
  ) {
    return []
  }
  const [boundary, start] = await Promise.all([realpath(checkout), realpath(cwd)])
  if (!relativePathInsideRoot(boundary, start)) {
    return []
  }
  const directories: string[] = [start]
  for (let dir = start; dir !== boundary; dir = dirname(dir)) {
    if (dir === dirname(dir)) {
      return []
    }
    directories.push(dirname(dir))
  }
  const trust = (dir: string) => valueAtKeyPath(config.projects, [dir, 'trust_level'])
  for (const [index, dir] of directories.entries()) {
    const marker = await markerAt(dir)
    if (!marker) {
      continue
    }
    if (dir === start || marker === 'unknown') {
      return []
    }
    const rootTrust = trust(dir)
    const inherit =
      rootTrust === undefined && marker === 'linked'
        ? await trustedMainCheckout(dir, trust)
        : rootTrust === 'trusted'
    const parents = directories.slice(1, index + 1).filter((path) => {
      const level = trust(path)
      return level === undefined ? inherit : level === 'trusted'
    })
    const layers = await mapWithConcurrency(parents, 4, (path) =>
      parentServers(path).catch(() => [])
    )
    return layers.flat()
  }
  return []
}
