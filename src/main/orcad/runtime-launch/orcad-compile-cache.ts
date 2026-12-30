import { lstat, mkdir, readdir, rm, statfs, utimes } from 'node:fs/promises'
import { enableCompileCache, getCompileCacheDir } from 'node:module'
import { dirname, join } from 'node:path'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { resolveUserDataPath } from '../host-runtime/orcad-app-paths'

declare const __ORCA_BUN_AOT__: boolean | undefined

const ORCAD_COMPILE_CACHE_DIRNAME = '.orcad-compile-cache'
const PROFILE_COMPILE_CACHE_DIRNAME = 'orcad-compile-cache'
const PROFILE_COMPILE_CACHE_KEEP = 3
const PROFILE_COMPILE_CACHE_MIN_FREE_BYTES = 100 * 1024 * 1024

type CompileCacheModule = {
  enableCompileCache?: (directory: string) => unknown
  getCompileCacheDir?: () => string | undefined
}

function defaultCompileCacheModule(): CompileCacheModule {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    return {}
  }
  return { enableCompileCache, getCompileCacheDir }
}

/** Managed slots hold their own cache; other installs may be signed or read-only, so theirs is in the profile. */
export async function enableOrcadCompileCache(
  slotDirectory: string,
  serverSha256: string,
  env: NodeJS.ProcessEnv = process.env,
  api: CompileCacheModule = defaultCompileCacheModule()
): Promise<void> {
  if (typeof api.enableCompileCache !== 'function') {
    return
  }
  try {
    api.enableCompileCache(
      env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]
        ? join(slotDirectory, ORCAD_COMPILE_CACHE_DIRNAME)
        : await prepareProfileCompileCache(serverSha256)
    )
  } catch {
    // Unwritable folders or older runtimes compile without a cache.
  }
}

/** Disposable children only: user-process descendants must not inherit slot cache paths. */
export function orcadCompileCacheEnv(
  slotDirectory: string,
  api: CompileCacheModule = defaultCompileCacheModule(),
  env: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const active = typeof api.getCompileCacheDir === 'function' ? api.getCompileCacheDir() : undefined
  if (!active) {
    return {}
  }
  if (env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) {
    return { NODE_COMPILE_CACHE: join(slotDirectory, ORCAD_COMPILE_CACHE_DIRNAME) }
  }
  // Preserve operator-specified caches on unmanaged hosts.
  const directory = dirname(active)
  return dirname(directory) === profileCompileCacheRoot() ? { NODE_COMPILE_CACHE: directory } : {}
}

function profileCompileCacheRoot(): string {
  return join(resolveUserDataPath(), PROFILE_COMPILE_CACHE_DIRNAME)
}

/** One folder per server build; throws when it cannot be private or the disk is nearly full. */
async function prepareProfileCompileCache(serverSha256: string): Promise<string> {
  const root = profileCompileCacheRoot()
  const current = join(root, serverSha256.slice(0, 16))
  await claimPrivateDirectory(root)
  await claimPrivateDirectory(current)
  // Another server may be pruning too; the next launch finishes what either leaves.
  await pruneProfileCompileCaches(root, current).catch(() => {})
  // Node leaves cut-off files behind on a full disk, taking space the profile database needs.
  const disk = await statfs(root)
  if (disk.bavail * disk.bsize < PROFILE_COMPILE_CACHE_MIN_FREE_BYTES) {
    throw new Error('Not enough free space for a compile cache')
  }
  return current
}

/** Node runs cached code as is, so no other user may own or write its folder. */
async function claimPrivateDirectory(directory: string): Promise<void> {
  // It usually exists; any other failure is caught by the check below.
  await mkdir(directory, { mode: 0o700 }).catch(() => {})
  const info = await lstat(directory)
  const isOurs =
    process.platform === 'win32' || (info.uid === process.getuid?.() && (info.mode & 0o022) === 0)
  if (!info.isDirectory() || !isOurs) {
    throw new Error(`${directory} is not a private folder`)
  }
}

/** Keeps the most recently launched builds; a running server that loses its folder only loses the cache. */
async function pruneProfileCompileCaches(root: string, current: string): Promise<void> {
  await utimes(current, new Date(), new Date())
  const paths = (await readdir(root)).map((name) => join(root, name))
  if (paths.length <= PROFILE_COMPILE_CACHE_KEEP) {
    return
  }
  const others = await Promise.all(
    paths
      .filter((path) => path !== current)
      .map(async (path) => ({ path, mtimeMs: (await lstat(path)).mtimeMs }))
  )
  others.sort((left, right) => right.mtimeMs - left.mtimeMs)
  await Promise.all(
    others
      .slice(PROFILE_COMPILE_CACHE_KEEP - 1)
      .map(({ path }) => rm(path, { recursive: true, force: true }))
  )
}
