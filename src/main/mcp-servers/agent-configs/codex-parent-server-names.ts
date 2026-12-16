import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { readNodeFileHandleWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'
import { codexSystemConfigPaths } from '../../codex/configuration/homes/codex-system-config-paths'
import { fileStatSignature } from '../../filesystem/file-stat-signature'
import { LOCAL_READ_OPEN_FLAGS } from '../../filesystem/local-file-io/local-regular-file-read'
import { parseAgentMcpConfigText, valueAtKeyPath } from './agent-mcp-config-read'

function nonUserConfigPaths(): string[] {
  const paths = codexSystemConfigPaths()
  if (process.platform === 'darwin') {
    const managed = '/Library/Managed Preferences'
    const domain = 'com.openai.codex.plist'
    paths.push(join(managed, domain), join(managed, userInfo().username, domain))
  }
  return paths
}

function trustKey(path: string): string {
  return process.platform === 'win32' ? path.replace(/[A-Z]+/g, (part) => part.toLowerCase()) : path
}

function projectTrust(projects: unknown): (dir: string) => unknown {
  const read = (dir: string) => valueAtKeyPath(projects, [dir, 'trust_level'])
  if (process.platform !== 'win32' || !projects || typeof projects !== 'object') {
    return read
  }
  // Codex prefers a lowercase key, then the first ASCII-case match in lexical order.
  const keys = new Map<string, string>()
  for (const key of Object.keys(projects)) {
    if (read(key) === undefined) {
      continue
    }
    const folded = trustKey(key)
    const previous = keys.get(folded)
    if (previous === undefined || key === folded || (previous !== folded && key < previous)) {
      keys.set(folded, key)
    }
  }
  return (dir) => read(keys.get(trustKey(dir)) ?? dir)
}

async function readRegularFile(path: string, limit: number): Promise<string | null> {
  const before = await lstat(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || (await realpath(path)) !== path) {
    return null
  }
  const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const expected = fileStatSignature(before)
    if (fileStatSignature(await handle.stat({ bigint: true })) !== expected) {
      return null
    }
    const { buffer } = await readNodeFileHandleWithinLimit(handle, limit, { regularFileOnly: true })
    if (
      (await realpath(path)) !== path ||
      fileStatSignature(await lstat(path, { bigint: true })) !== expected
    ) {
      return null
    }
    return buffer.toString('utf8')
  } finally {
    await handle.close()
  }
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

async function parentServers(dir: string): Promise<string[]> {
  const folder = join(dir, '.codex')
  if (!(await lstat(folder)).isDirectory()) {
    return []
  }
  const text = await readRegularFile(join(folder, 'config.toml'), 1024 * 1024)
  const servers = text && parseAgentMcpConfigText(text, 'toml')?.mcp_servers
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    return []
  }
  return Object.entries(servers).flatMap(([name, entry]) => {
    // A project may set only enabled or tool filters, relying on Orca to provide its transport.
    const transport = valueAtKeyPath(entry, ['command']) ?? valueAtKeyPath(entry, ['url'])
    if (typeof transport !== 'string' || !transport.trim()) {
      return []
    }
    return [name]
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
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return null
}

export async function codexParentServerNames(
  config: Record<string, unknown>,
  checkout: string,
  cwd: string,
  systemPaths?: readonly string[]
): Promise<string[]> {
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
  if (!relativePathInsideRoot(boundary, start) || trustKey(start) !== trustKey(resolve(cwd))) {
    return []
  }
  const directories: string[] = [start]
  for (let dir = start; dir !== boundary; dir = dirname(dir)) {
    if (dir === dirname(dir)) {
      return []
    }
    directories.push(dirname(dir))
  }
  // System and managed layers can override both markers and trust before project discovery.
  const absent = await Promise.all(
    (systemPaths ?? nonUserConfigPaths()).map((path) =>
      lstat(path).then(() => false, isDefinitiveAbsence)
    )
  )
  if (!absent.every(Boolean)) {
    return []
  }
  const trust = projectTrust(config.projects)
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
