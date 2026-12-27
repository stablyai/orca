import { open } from 'node:fs/promises'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { assertLocalTerminalArtifactPathStillCanonical } from './local-artifact-read'
import {
  LOCAL_READ_OPEN_FLAGS,
  NOT_A_REGULAR_FILE_MESSAGE
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { localTerminalArtifactContentDigest } from './artifact-integrity'
import type { RuntimeFileStatLike, TerminalFileContentBlocks } from './file-grants'

/** Stat and content digest come from one handle to retain the existing swap protection. */
export async function statLocalTerminalArtifact(absolutePath: string): Promise<{
  stats: RuntimeFileStatLike & { isDirectory: () => boolean }
  contentDigest: string | null
  contentBlocks: TerminalFileContentBlocks | null
  /** Null for a folder or a file too large to read whole. */
  binary: boolean | null
}> {
  await assertLocalTerminalArtifactPathStillCanonical(absolutePath)
  const handle = await open(windowsFsPath(absolutePath), LOCAL_READ_OPEN_FLAGS)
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
