// `orca bot avatar set`: a picture generated from a description, or read from an image, becomes a
// bot's own. A bot reaches only itself; its owner names any bot.
import { readFile, stat } from 'node:fs/promises'
import {
  BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_SOURCE_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
  isBotAvatarImage
} from '../../../../shared/bot-avatar'
import { BotAvatarSet } from '../../../../shared/rpc-contract/bot-avatar-params'
import { generateBotPicture } from '../../../avatar-generation/bot-picture-generation'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { defineMethod, InvalidArgumentError } from '../core'
import { namedOrCallerBot } from './bots-caller-bot'

async function readImage(path: string): Promise<Buffer> {
  const found = await stat(path).catch(() => null)
  if (!found?.isFile() || found.size > MAX_BOT_AVATAR_SOURCE_BYTES) {
    throw new InvalidArgumentError('Pass an image file of 10 MB or less.')
  }
  return readFile(path)
}

/** What the picker would save: a 512 px square PNG. A Node host can't crop, so it takes one as is. */
function pictureOf(source: Buffer): Uint8Array {
  const encode = getRuntimeDesktopSurface().encodeSquarePng
  const png = encode ? encode(source, BOT_AVATAR_SIZE, MIN_BOT_AVATAR_SOURCE_SIDE) : source
  if (!png || !isBotAvatarImage(png)) {
    throw new InvalidArgumentError(
      encode
        ? `Use a PNG or JPEG at least ${MIN_BOT_AVATAR_SOURCE_SIDE} px on its short side.`
        : 'This Orca server has no window to resize pictures: pass a square PNG of 512 to 2000 px, 2 MB or less.'
    )
  }
  return png
}

export const BOT_AVATAR_SET_METHOD = defineMethod({
  name: 'bots.avatar.set',
  permission: 'workspace',
  share: 'not-shared',
  params: BotAvatarSet,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, callerBot } = namedOrCallerBot(params, context)
    if (callerBot && callerBot.id !== bot.id) {
      throw new InvalidArgumentError('A bot can change only its own picture.')
    }
    if (params.path !== undefined && context.pairedDeviceId !== undefined) {
      throw new InvalidArgumentError('A paired computer sends the picture itself, not a path.')
    }
    let source: Buffer
    let generatedBy: string | null = null
    if (params.description !== undefined) {
      const made = await generateBotPicture({
        description: params.description,
        preferred: runtime.requireStore().getSettings().avatarGenerationAgent,
        agentEnvironment: runtime.getCommitMessageAgentEnvironmentResolvers(),
        signal: context.signal ?? new AbortController().signal
      })
      source = made.image
      generatedBy = made.agent
    } else {
      source =
        params.path !== undefined
          ? await readImage(params.path)
          : Buffer.from(params.image ?? '', 'base64')
    }
    const saved = await runtime.bots.setAvatarImage(bot.id, pictureOf(source))
    return { botId: saved.id, botName: saved.name, generatedBy }
  }
})
