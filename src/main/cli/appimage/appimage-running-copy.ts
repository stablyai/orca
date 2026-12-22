import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { leaseAppImageGenerationForCurrentProcess } from './appimage-generation-lease'

// Reopening APPIMAGE after an update can select a different build.
let runningRoot: string | undefined

export async function runningAppImageCopy(): Promise<string | undefined> {
  const root = runningRoot
  if (!root) {
    return undefined
  }
  const cache = await realpath(dirname(dirname(root)))
  const namespace = join(cache, basename(dirname(root)))
  const dir = join(namespace, basename(root))
  const dirs = await Promise.all([cache, namespace, dir].map((path) => lstat(path)))
  const uid = process.getuid?.()
  // With umask 0002, subdirectories inside our private cache can be group-writable.
  const privateCache = (dirs[0].mode & 0o077) === 0
  for (const entry of dirs) {
    if (
      !entry.isDirectory() ||
      entry.uid !== uid ||
      (entry.mode & (privateCache ? 0o002 : 0o022)) !== 0
    ) {
      return undefined
    }
  }
  return dir
}

export function rememberRunningAppImageCopy(root: string): void {
  runningRoot = root
  // A second launch can prune this build between agent launches.
  void runningAppImageCopy()
    .then(async (dir) => {
      if (dir) {
        await leaseAppImageGenerationForCurrentProcess({ execPath: join(dir, 'orca-ide') })
      }
    })
    .catch(() => {})
}
