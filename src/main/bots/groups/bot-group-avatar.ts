import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_BOT_AVATAR_BYTES } from '#shared/bot-avatar'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import {
  LOCAL_READ_OPEN_FLAGS,
  readLocalFileBounded
} from '../../filesystem/local-file-io/local-regular-file-read'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { botAvatarUploadLabel } from '../avatars/bot-avatar-revision'

// Outside the group's shared workspace. Neither the id nor the upload label is a path component.
async function picturePath(group: BotGroup, create = false): Promise<string> {
  const root = join(getProfileUserDataPath(), 'bot-group-avatars')
  if (create) {
    await mkdir(root, { recursive: true, mode: 0o700 })
  }
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('bot_avatar_home_unreadable')
  }
  const key = createHash('sha256')
    .update(JSON.stringify([group.id, group.avatar]))
    .digest('hex')
  return join(root, `${key}.png`)
}

/** Never serve a replacement under an earlier label, even when the read spans the edit. */
export async function readBotGroupAvatar(group: BotGroup, avatar: string): Promise<Buffer | null> {
  if (group.avatar !== avatar) {
    return null
  }
  try {
    const path = await picturePath(group)
    if (!(await lstat(path)).isFile()) {
      return null
    }
    const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > MAX_BOT_AVATAR_BYTES) {
        return null
      }
      const png = await readLocalFileBounded(handle, MAX_BOT_AVATAR_BYTES, stat.size)
      return botAvatarUploadLabel(png) === avatar ? png : null
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

export async function removeBotGroupAvatar(group: BotGroup): Promise<void> {
  if (!group.avatar) {
    return
  }
  try {
    await unlink(await picturePath(group))
  } catch (error) {
    const code = errnoCodeOrUnknown(error)
    if (code !== 'ENOENT') {
      console.warn('[bot-groups] could not remove the old group picture', code)
    }
  }
}

export async function writeBotGroupAvatar(group: BotGroup, png: Uint8Array): Promise<void> {
  const path = await picturePath(group, true)
  await writeFileDurable(durableWriteTempPath(path), path, png, 0o600)
}
