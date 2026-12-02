import { createHash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'

export async function assertMatchingExistingTarget(
  sourcePath: string,
  targetPath: string,
  {
    checkSharedWriterLock,
    signal
  }: { checkSharedWriterLock?: () => Promise<void>; signal?: AbortSignal } = {}
): Promise<void> {
  signal?.throwIfAborted()
  const [sourceStat, targetStat] = await Promise.all([lstat(sourcePath), lstat(targetPath)])
  signal?.throwIfAborted()
  const sharedFile = sourceStat.dev === targetStat.dev && sourceStat.ino === targetStat.ino
  if (
    !targetStat.isFile() ||
    targetStat.isSymbolicLink() ||
    sourceStat.size !== targetStat.size ||
    (!sharedFile &&
      (await fileDigest(sourcePath, signal)) !== (await fileDigest(targetPath, signal)))
  ) {
    throw new Error('The destination account has a different copy of this chat’s history.')
  }
  if (sharedFile) {
    await checkSharedWriterLock?.()
  }
}

async function fileDigest(filePath: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(64 * 1024)
  signal?.throwIfAborted()
  const file = await open(filePath, 'r')
  try {
    signal?.throwIfAborted()
    for (;;) {
      const { bytesRead } = await file.read({ buffer })
      signal?.throwIfAborted()
      if (bytesRead === 0) {
        break
      }
      hash.update(buffer.subarray(0, bytesRead))
    }
  } finally {
    await file.close()
  }
  signal?.throwIfAborted()
  return hash.digest('hex')
}
