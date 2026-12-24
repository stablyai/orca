// `orca bot avatar set`: a picture generated from a description, or read from an image, becomes a
// bot's own. A bot reaches only itself; its owner names any bot.
import { readFile, stat } from 'node:fs/promises'
import {
  BOT_AVATAR_SIZE,
  MAX_BOT_AVATAR_SOURCE_BYTES,
  MIN_BOT_AVATAR_SOURCE_SIDE,
  isBotAvatarImage,
  type BotPictureRevision
} from '../../../../shared/bot-avatar'
import { BotAvatarSet } from '../../../../shared/rpc-contract/bot-avatar-params'
import { generateBotPicture } from '../../../avatar-generation/bot-picture-generation'
import { botOfCaller } from '../../../bots/bot-of-caller'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { defineMethod, InvalidArgumentError } from '../core'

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
    runtime.bots.assertEnabled()
    // A Look around run is its bot too, though its session is none of the bot's chats.
    const callerBot = botOfCaller(runtime, params.callerSessionId, context.pairedDeviceId)
    const bot = params.botId
      ? runtime.bots.list().find((entry) => entry.id === params.botId)
      : callerBot
    if (!bot) {
      throw new InvalidArgumentError(
        params.botId ? 'bot_not_found' : 'Name the bot with --bot, or run this from the bot’s chat.'
      )
    }
    if (callerBot && callerBot.id !== bot.id) {
      throw new InvalidArgumentError('A bot can change only its own picture.')
    }
    if (params.path !== undefined && context.pairedDeviceId !== undefined) {
      throw new InvalidArgumentError('A paired computer sends the picture itself, not a path.')
    }
    let source: Buffer
    let generatedBy: string | null = null
    let startedFrom: BotPictureRevision | undefined
    if (params.description !== undefined) {
      // Generating takes minutes: a picture or look chosen meanwhile is kept.
      startedFrom = await runtime.bots.generationRevision(
        bot.id,
        bot.avatarRevision ?? 0,
        bot.avatarRevisionEpoch
      )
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
    const saved = await runtime.bots
      .setAvatarImage(bot.id, pictureOf(source), startedFrom?.revision, startedFrom?.epoch)
      .catch((error: unknown) => {
        if (error instanceof Error && error.message === 'bot_avatar_changed') {
          throw new InvalidArgumentError(
            `${bot.name}'s picture or look was changed while this one was being made, so it was kept. Run the command again to replace it.`
          )
        }
        throw error
      })
    return { botId: saved.id, botName: saved.name, generatedBy }
  }
})
