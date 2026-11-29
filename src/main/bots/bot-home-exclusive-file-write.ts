import { constants as fsConstants } from 'node:fs'
import { link, open, rm } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { durableWriteTempPath } from '../filesystem/durable-file-write'
import { isHardLinkUnsupported } from '../filesystem/hard-link-unsupported-error'

const MAX_STAGE_ATTEMPTS = 16

/** Creates a brand-new regular file exclusively without following symlinks, cleaning up only if created here. */
export async function writeNewFileExclusiveDurable(
  filePath: string,
  content: string | Uint8Array,
  mode?: number
): Promise<void> {
  const flags =
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  let created = false
  try {
    handle = await open(filePath, flags, mode ?? 0o666)
    created = true
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()
    handle = null
  } catch (error) {
    await handle?.close().catch(() => {})
    if (created) {
      await rm(filePath, { force: true }).catch(() => {})
    }
    throw error
  }
}

/** Stages `content` into a newly created exclusive temp file inside the pinned directory, retrying collisions. */
export async function stageDurableFileInPinnedDir(
  targetInPinned: string,
  content: string | Uint8Array,
  mode?: number
): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    const tmpInPinned = durableWriteTempPath(targetInPinned)
    try {
      await writeNewFileExclusiveDurable(tmpInPinned, content, mode)
      return tmpInPinned
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      if ((code === 'EEXIST' || code === 'ELOOP') && attempt + 1 < MAX_STAGE_ATTEMPTS) {
        continue
      }
      throw error
    }
  }
}

/** Writes `content` to a new file in a pinned directory, publishing via hardlink after durable write. */
export async function writeExclusiveFileInPinnedDir(
  targetInPinned: string,
  content: string | Uint8Array,
  existingMode: number | null,
  assertNotSymlink: () => Promise<unknown>
): Promise<boolean> {
  const tmpInPinned = await stageDurableFileInPinnedDir(
    targetInPinned,
    content,
    existingMode ?? undefined
  )
  try {
    await assertNotSymlink()
    try {
      await link(tmpInPinned, targetInPinned)
      return true
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      if (code === 'EEXIST') {
        await assertNotSymlink()
        return false
      }
      if (isHardLinkUnsupported(error)) {
        try {
          await writeNewFileExclusiveDurable(targetInPinned, content, existingMode ?? undefined)
          return true
        } catch (fallbackError) {
          const fallbackCode = errnoCodeOrUnknown(fallbackError)
          if (fallbackCode === 'ELOOP') {
            throw new Error('bot_home_symlink_escape')
          }
          if (fallbackCode === 'EEXIST') {
            await assertNotSymlink()
            return false
          }
          throw fallbackError
        }
      }
      throw error
    }
  } finally {
    await rm(tmpInPinned, { force: true }).catch(() => {})
  }
}
