import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { parseDocument } from 'yaml'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../shared/open-directory'

const MAX_ENTRIES = 200_000
const STAT_BATCH_SIZE = 16
const MAX_PNPM_MANIFEST_BYTES = 256 * 1024

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

async function lstatIfPresent(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    return undefined
  }
}

async function pnpmStoreDevice(path: string): Promise<bigint | undefined> {
  if (!isAbsolute(path)) {
    return undefined
  }
  if (process.platform === 'win32') {
    // The checkout controls this path. Do not follow a UNC path, junction or symlink.
    if (!/^[a-z]:[\\/][^:]*$/i.test(path)) {
      return undefined
    }
    path = resolve(path)
    const { root } = parse(path)
    const components = path.slice(root.length).split(sep)
    let parent = root
    for (const component of components.slice(0, -1)) {
      parent = join(parent, component)
      if (!(await lstatIfPresent(parent))?.isDirectory()) {
        return undefined
      }
    }
  }
  const stats = await lstatIfPresent(path)
  return stats?.isDirectory() ? stats.dev : undefined
}

function pathKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

async function sharedPnpmVirtualStore(
  root: string,
  nodeModules: string,
  device: bigint
): Promise<string | undefined> {
  const manifest = join(nodeModules, '.modules.yaml')
  const stats = await lstatIfPresent(manifest)
  if (!stats) {
    return undefined
  }
  if (!stats.isFile()) {
    throw new Error('Unexpected package manifest type')
  }
  const file = await open(
    manifest,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const current = await file.stat({ bigint: true })
    if (
      !current.isFile() ||
      current.dev !== stats.dev ||
      current.ino !== stats.ino ||
      current.size > MAX_PNPM_MANIFEST_BYTES
    ) {
      throw new Error('Package manifest could not be inspected')
    }
    const size = Number(current.size)
    const contents = Buffer.alloc(size + 1)
    const { bytesRead } = await file.read(contents, 0, contents.length, 0)
    if (bytesRead !== size) {
      throw new Error('Package manifest changed during measurement')
    }
    const doc = parseDocument(contents.toString('utf8', 0, bytesRead))
    const storeDir = doc.get('storeDir')
    const virtualStoreDir = doc.get('virtualStoreDir') ?? '.pnpm'
    if (doc.errors.length || typeof storeDir !== 'string' || typeof virtualStoreDir !== 'string') {
      throw new Error('Package manifest could not be inspected')
    }
    if (process.platform === 'win32' && /^[\\/]{2}/.test(virtualStoreDir)) {
      return undefined
    }
    const virtualStore = resolve(nodeModules, virtualStoreDir)
    if (!isInside(root, virtualStore)) {
      return undefined
    }
    // pnpm can reflink on the same device even when the installed files have one link.
    const storeDevice = await pnpmStoreDevice(storeDir)
    if (storeDevice !== undefined && storeDevice !== device) {
      return undefined
    }
    if (!isInside(nodeModules, virtualStore)) {
      throw new Error('Package store could be shared outside its node_modules directory')
    }
    return virtualStore
  } finally {
    await file.close()
  }
}

function allocatedBytes(stats: BigIntStats): bigint {
  return stats.blocks >= 0n ? stats.blocks * 512n : stats.size
}

// Neither stat nor link counts expose the sharing state of arbitrary cloned extents.
export async function measureWorkspaceReclaimableSize(
  path: string,
  windowsInventory?: string
): Promise<number | undefined> {
  try {
    const rootStats = await lstat(path, { bigint: true })
    if (!rootStats.isDirectory()) {
      return undefined
    }
    const root = await realpath(path)
    const { dev: device } = rootStats
    const virtualStores = new Set<string>()
    const hardlinks = new Map<bigint, { seen: bigint; links: bigint; bytes: bigint }>()
    let bytes = 0n
    const inspectFiles = async (paths: string[]): Promise<void> => {
      const results = await Promise.all(paths.map((file) => lstat(file, { bigint: true })))
      paths.length = 0
      for (const stats of results) {
        if (stats.dev !== device || !stats.isFile()) {
          continue
        }
        if (stats.nlink === 1n) {
          bytes += allocatedBytes(stats)
        } else if (stats.nlink > 1n && stats.ino !== 0n) {
          const group = hardlinks.get(stats.ino) ?? {
            seen: 0n,
            links: stats.nlink,
            bytes: allocatedBytes(stats)
          }
          group.seen += 1n
          if (group.links !== stats.nlink) {
            throw new Error('Hard links changed during measurement')
          }
          hardlinks.set(stats.ino, group)
        }
      }
    }
    const inspectDirectory = async (directory: string): Promise<boolean> => {
      const stats = await lstat(directory, { bigint: true })
      if (directory === root && (stats.dev !== device || stats.ino !== rootStats.ino)) {
        throw new Error('Checkout changed during measurement')
      }
      if (!stats.isDirectory() || stats.dev !== device) {
        return false
      }
      if (pathKey(await realpath(directory)) !== pathKey(directory)) {
        throw new Error('Directory changed during measurement')
      }
      if (pathKey(basename(directory)) === 'node_modules') {
        const virtualStore = await sharedPnpmVirtualStore(root, directory, device)
        if (virtualStore !== undefined) {
          virtualStores.add(pathKey(virtualStore))
        }
      }
      bytes += allocatedBytes(stats)
      return true
    }
    if (process.platform === 'win32') {
      if (windowsInventory === undefined) {
        return undefined
      }
      await inspectDirectory(root)
      const files: string[] = []
      const skipped = new Set<string>()
      for (const record of windowsInventory.split('\0')) {
        if (!record) {
          continue
        }
        const kind = record[0]
        const child = resolve(root, record.slice(1))
        if ((kind !== 'd' && kind !== 'f') || !isInside(root, child)) {
          return undefined
        }
        const path = pathKey(child)
        if (skipped.has(pathKey(dirname(child))) || virtualStores.has(path)) {
          if (kind === 'd') {
            skipped.add(path)
          }
        } else if (kind === 'd') {
          if (!(await inspectDirectory(child))) {
            skipped.add(path)
          }
        } else {
          files.push(child)
          if (files.length === STAT_BATCH_SIZE) {
            await inspectFiles(files)
          }
        }
      }
      await inspectFiles(files)
    } else {
      const pending = [root]
      let entries = 1
      while (pending.length > 0) {
        const directory = pending.pop()!
        if (!(await inspectDirectory(directory))) {
          continue
        }
        const files: string[] = []
        for await (const entry of await openDirectory(directory)) {
          if (++entries > MAX_ENTRIES) {
            return undefined
          }
          const child = join(directory, entry.name)
          if (entry.isSymbolicLink() || virtualStores.has(pathKey(child))) {
            continue
          }
          if (entry.isDirectory()) {
            pending.push(child)
          } else if (entry.isFile()) {
            files.push(child)
            if (files.length === STAT_BATCH_SIZE) {
              await inspectFiles(files)
            }
          }
        }
        await inspectFiles(files)
      }
    }
    for (const group of hardlinks.values()) {
      if (group.seen === group.links) {
        bytes += group.bytes
      }
    }
    return bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bytes) : undefined
  } catch {
    return undefined
  }
}
