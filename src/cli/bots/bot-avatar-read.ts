import { lstat, open, unlink } from 'node:fs/promises'
import { isBotAvatarImage, MAX_BOT_AVATAR_BYTES } from '#shared/bot-avatar'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { toWslCallerPath } from '../hosts/wsl-caller-distro'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { refuseForwardedShell } from '../slack/slack-action-files'
import { callBots, findBot } from './bot'

async function savePicture(path: string, png: Buffer): Promise<void> {
  const file = await open(path, 'wx', 0o600)
  try {
    await file.writeFile(png)
  } catch (error) {
    // A failed write must not remove a replacement at the same path.
    const created = await file.stat({ bigint: true }).catch(() => null)
    const current = await lstat(path, { bigint: true }).catch(() => null)
    if (created && current && created.dev === current.dev && created.ino === current.ino) {
      await unlink(path).catch(() => {})
    }
    throw error
  } finally {
    await file.close()
  }
}

export const BOT_AVATAR_READ_HANDLERS: Record<string, CommandHandler> = {
  'bot avatar read': async ({ flags, client, cwd, json }) => {
    refuseForwardedShell()
    const selector = getRequiredStringFlag(flags, 'bot')
    const path = resolveCallerFilePath(getRequiredStringFlag(flags, 'out'), cwd)
    const bot = await findBot(client, selector)
    const response = await callBots(client, 'bots.avatar.read', {
      botId: bot.id
    })
    const encoded = 'png' in response.result ? response.result.png : undefined
    if (encoded === null) {
      throw new RuntimeClientError('invalid_argument', `Bot ${bot.name} has no uploaded picture`)
    }
    if (typeof encoded !== 'string' || encoded.length > Math.ceil(MAX_BOT_AVATAR_BYTES / 3) * 4) {
      throw new RuntimeClientError('invalid_argument', 'The avatar exceeds the image size limit')
    }
    const png = Buffer.from(encoded, 'base64')
    if (png.byteLength > MAX_BOT_AVATAR_BYTES) {
      throw new RuntimeClientError('invalid_argument', 'The avatar exceeds the image size limit')
    }
    if (png.toString('base64') !== encoded || !isBotAvatarImage(png)) {
      throw new RuntimeClientError('invalid_argument', 'The avatar is not a supported PNG')
    }
    await savePicture(path, png)
    const out = toWslCallerPath(path)
    printResult(
      { ...response, result: { botId: bot.id, out, bytes: png.byteLength } },
      json,
      () => `Copied ${png.byteLength} avatar bytes for ${bot.name} to ${out}`
    )
  }
}
