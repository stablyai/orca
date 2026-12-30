import { constants } from 'node:fs'
import { access, open, lstat } from 'node:fs/promises'
import { dirname } from 'node:path'

export {
  SHELL_LIFECYCLE_BINDING_ENV,
  SHELL_LIFECYCLE_STATE_ENV,
  createShellLifecycleStateFile,
  claimShellLifecycleStateFile,
  releaseShellLifecycleStateFile,
  withShellLifecycleStateFile,
  trackShellLifecycleStateLease,
  prepareShellLifecycleStateLease,
  validateShellLifecycleStateLease,
  registerImportedShellLifecycleStateLease
} from './managed-shell-lifecycle-state-lease'
export type { ShellLifecycleLeaseReceipt } from './managed-shell-lifecycle-state-lease'

export async function readShellLifecycleStateFile(
  path: string | undefined
): Promise<{ value: string; ageMs: number } | null> {
  if (!path || process.platform === 'win32') {
    return null
  }
  try {
    const dir = await open(
      dirname(path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    )
    try {
      const parent = await dir.stat()
      if (
        !parent.isDirectory() ||
        parent.uid !== process.getuid?.() ||
        (parent.mode & 0o077) !== 0
      ) {
        return null
      }
      await access(path, constants.W_OK)
      const file = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      try {
        const before = await file.stat({ bigint: true })
        if (
          !before.isFile() ||
          before.size > 512n ||
          before.uid !== BigInt(parent.uid) ||
          (before.mode & 0o077n) !== 0n ||
          (before.mode & 0o200n) === 0n
        ) {
          return null
        }
        const buffer = Buffer.alloc(513)
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
        const after = await file.stat({ bigint: true })
        const current = await lstat(path, { bigint: true })
        const currentParent = await lstat(dirname(path))
        if (
          current.dev !== after.dev ||
          current.ino !== after.ino ||
          currentParent.dev !== parent.dev ||
          currentParent.ino !== parent.ino ||
          currentParent.mode !== parent.mode ||
          currentParent.uid !== parent.uid ||
          current.size !== after.size ||
          current.mtimeNs !== after.mtimeNs ||
          current.ctimeNs !== after.ctimeNs
        ) {
          return null
        }
        if (
          before.size !== BigInt(bytesRead) ||
          before.size !== after.size ||
          before.mtimeNs !== after.mtimeNs ||
          before.ctimeNs !== after.ctimeNs
        ) {
          return null
        }
        const ageMs = Date.now() - Math.floor(Number(after.mtimeNs) / 1_000_000)
        if (!Number.isFinite(ageMs) || ageMs < 0) {
          return null
        }
        return { value: buffer.toString('utf8', 0, bytesRead), ageMs }
      } finally {
        await file.close()
      }
    } finally {
      await dir.close()
    }
  } catch {
    return null
  }
}
