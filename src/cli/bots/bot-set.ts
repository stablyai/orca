import { z } from 'zod'
import { isBotAvatarImage, isBotAvatarVariant, MAX_BOT_AVATAR_BYTES } from '../../shared/bot-avatar'
import { BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { isAnimatedPng } from '../../shared/file-preview/raster-image-dimensions'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import type { Bot } from '../../shared/bot-types'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { applyBotAgentSetupEdit, getBotAgentSetupEdit } from '../automations/automation-bot-create'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

async function pictureFile(path: string, cwd: string, limit: number): Promise<Buffer> {
  try {
    return (
      await readNodeFileWithinLimit(resolveCallerFilePath(path, cwd), limit, {
        regularFileOnly: true
      })
    ).buffer
  } catch {
    throw new RuntimeClientError(
      'invalid_argument',
      `Cannot read ${path}. Use regular files up to 2 MB combined.`
    )
  }
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot picture set': async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const idle = await pictureFile(getRequiredStringFlag(flags, 'idle'), cwd, MAX_BOT_AVATAR_BYTES)
    if (!isBotAvatarImage(idle) || isAnimatedPng(idle)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--idle takes a square still PNG, 512 to 2000 px. Use Edit bot picture for an animated idle image.'
      )
    }
    const path = getPresentStringFlag(flags, 'working')
    const working = path ? await pictureFile(path, cwd, MAX_BOT_AVATAR_BYTES - idle.length) : null
    if (working && !isBotAvatarVariant(working)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--working takes a PNG, GIF, WebP or APNG, 128 to 2000 px per side.'
      )
    }
    const bot = await findBot(client, selector)
    const params = {
      botId: bot.id,
      png: idle.toString('base64'),
      ...(working && { variants: { working: working.toString('base64') } })
    }
    if (
      client.isRemote &&
      Buffer.byteLength(JSON.stringify(params)) > PAIRED_REQUEST_PARAMS_MAX_BYTES
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        'These pictures are too large for a paired computer. Use smaller files or run the command on that computer.'
      )
    }
    const result = await client.call<{ bot: Bot }>('bots.avatar.upload', params, {
      requestSelection: working
        ? {
            paramsForStatus(raw) {
              const status = z.object({ capabilities: z.array(z.string()) }).safeParse(raw)
              if (
                !status.success ||
                !status.data.capabilities.includes(BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY)
              ) {
                throw new RuntimeClientError(
                  'incompatible_runtime',
                  'Update the Orca host before setting a working picture.'
                )
              }
              return params
            }
          }
        : undefined
    })
    printResult(result, json, ({ bot: updated }) => `Updated the picture for ${updated.name}.`)
  },
  'bot set': async ({ flags, client, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const edit = getBotAgentSetupEdit(flags)
    if (edit?.kind !== 'set') {
      throw new RuntimeClientError('invalid_argument', 'Pass --model, --effort or both.')
    }

    const bot = await findBot(client, selector)
    const launch = applyBotAgentSetupEdit(bot, edit)?.launch
    if (
      !launch ||
      (flags.has('model') && launch.model !== flags.get('model')) ||
      (flags.has('effort') && launch.options?.effort !== flags.get('effort'))
    ) {
      throw new RuntimeClientError('invalid_argument', 'Invalid launch choice')
    }

    const result = await callBots<{ bot: Bot }>(client, 'bots.update', {
      botId: bot.id,
      updates: { launch }
    })
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      const effortNote = effort ? ` (effort ${effort})` : ''
      return `Updated ${updated.name} to use ${model}${effortNote}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
