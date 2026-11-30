import { writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isBotAvatarImage, MAX_BOT_AVATAR_BYTES } from '#shared/bot-avatar'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

export const BOT_AVATAR_READ_HANDLERS: Record<string, CommandHandler> = {
  'bot avatar read': async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const out = resolve(cwd, getRequiredStringFlag(flags, 'out'))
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
    // Exclusive creation refuses existing files and symlinks without changing their contents.
    await writeFile(out, png, { flag: 'wx', mode: 0o600 })
    printResult(
      { ...response, result: { botId: bot.id, out, bytes: png.byteLength } },
      json,
      () => `Saved ${bot.name}'s picture to ${out}`
    )
  }
}
