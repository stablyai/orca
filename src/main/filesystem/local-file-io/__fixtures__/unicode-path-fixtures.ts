import { mkdir, mkdtemp, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const UNICODE_TEST_FOLDER = '테스트프로젝트'

function isEEXIST(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

/** Canonicalize macOS /var temp aliases before building fixtures. */
export async function makeUnicodeScratchDir(prefix = 'orca-unicode-path-'): Promise<string> {
  return mkdtemp(join(await realpath(tmpdir()), prefix))
}

/** One directory, both spellings. EEXIST means the filesystem already folded them itself. */
export async function makeOneDirectoryTwoSpellings(
  scratch: string,
  folder = UNICODE_TEST_FOLDER
): Promise<{ onDisk: string; registered: string }> {
  const onDisk = join(scratch, folder.normalize('NFD'))
  const registered = join(scratch, folder.normalize('NFC'))
  await mkdir(onDisk)
  try {
    await symlink(onDisk, registered, 'junction')
  } catch (error) {
    if (!isEEXIST(error)) {
      throw error
    }
  }
  return { onDisk, registered }
}

/** Two canonically equal names as two distinct directories; null where the filesystem folds them. */
export async function makeDistinctSiblings(
  scratch: string,
  folder = UNICODE_TEST_FOLDER
): Promise<{ registered: string; sibling: string } | null> {
  const registered = join(scratch, folder.normalize('NFC'))
  const sibling = join(scratch, folder.normalize('NFD'))
  await mkdir(registered)
  try {
    await mkdir(sibling)
  } catch (error) {
    if (isEEXIST(error)) {
      return null
    }
    throw error
  }
  return { registered, sibling }
}
