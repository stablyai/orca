import { constants, open } from 'node:fs/promises'
import { assertLocalTerminalArtifactPathStillCanonical } from './local-artifact-read'
import {
  LOCAL_READ_OPEN_FLAGS,
  NOT_A_REGULAR_FILE_MESSAGE
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { localTerminalArtifactContentDigest } from './artifact-integrity'
import type { RuntimeFileStatLike, TerminalFileContentBlocks } from './file-grants'

export async function statLocalTerminalArtifact(absolutePath: string) {
  return statTerminalArtifactAtDiskPath(
    await assertLocalTerminalArtifactPathStillCanonical(absolutePath)
  )
}

/** The caller pins the disk path before opening it; the stat and digest come from one handle. */
export async function statTerminalArtifactAtDiskPath(diskPath: string): Promise<{
  stats: RuntimeFileStatLike & { isDirectory: () => boolean }
  contentDigest: string | null
  contentBlocks: TerminalFileContentBlocks | null
  /** Null for a folder or a file too large to read whole. */
  binary: boolean | null
}> {
  const handle = await open(diskPath, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
  try {
    const stats = await handle.stat()
    if (!stats.isDirectory() && !stats.isFile()) {
      throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
    }
    const content = stats.isDirectory()
      ? { contentDigest: null, contentBlocks: null, binary: null }
      : await localTerminalArtifactContentDigest(handle, stats.size)
    return { stats, ...content }
  } finally {
    await handle.close()
  }
}
