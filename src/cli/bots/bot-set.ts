import { z } from 'zod'
import {
  BOT_AVATAR_POSES,
  type BotAvatarPose,
  type BotAvatarVariants,
  isBotAvatarImage,
  isBotAvatarVariant,
  MAX_BOT_AVATAR_BYTES
} from '#shared/bot-avatar'
import { BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { isAnimatedPng } from '#shared/file-preview/raster-image-dimensions'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '#shared/remote-runtime/paired-request-budget'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, or a combination.')
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  if (rawAgent !== undefined && !isBotAgent(rawAgent)) {
    const heldBack = BOT_HELD_BACK_AGENTS.some((entry) => entry === rawAgent)
    invalid(
      `Bots can't run on ${rawAgent}${heldBack ? ' yet' : ''}; use one of: ${BOT_AGENTS.join(', ')}.`
    )
  }
  const parsed = BotSetupEditSchema.safeParse({
    ...(rawAgent !== undefined ? { agent: rawAgent } : {}),
    ...(rawModel !== undefined ? { model: defaultToNull(rawModel) } : {}),
    ...(rawEffort !== undefined ? { effort: defaultToNull(rawEffort) } : {})
  })
  if (!parsed.success) {
    invalid(parsed.error.issues[0]?.message ?? 'Invalid launch choice')
  }
  return parsed.data
}

const isUnsupportedSetupEditError = (error: unknown) =>
  error instanceof RuntimeClientError &&
  error.code === 'invalid_argument' &&
  /unrecognized key.*setupEdit/i.test(error.message)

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

const POSE_FLAGS: Record<BotAvatarPose, string> = {
  working: 'working',
  needsYou: 'needs-you',
  done: 'done'
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot picture set': async ({ flags, client, cwd, json }) => {
    const selector = getRequiredStringFlag(flags, 'bot')
    const still = await pictureFile(
      getRequiredStringFlag(flags, 'still'),
      cwd,
      MAX_BOT_AVATAR_BYTES
    )
    if (!isBotAvatarImage(still) || isAnimatedPng(still)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--still takes a square still PNG, 512 to 2000 px.'
      )
    }
    const variants: BotAvatarVariants = {}
    let left = MAX_BOT_AVATAR_BYTES - still.length
    for (const pose of BOT_AVATAR_POSES) {
      const flag = POSE_FLAGS[pose]
      const path = getPresentStringFlag(flags, flag)
      if (!path) {
        continue
      }
      const image = await pictureFile(path, cwd, left)
      if (!isBotAvatarVariant(image)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--${flag} takes a PNG, GIF, WebP or APNG, 128 to 2000 px per side.`
        )
      }
      left -= image.length
      variants[pose] = image.toString('base64')
    }
    const animated = Object.keys(variants).length > 0
    const bot = await findBot(client, selector)
    const params = {
      botId: bot.id,
      png: still.toString('base64'),
      ...(animated && { variants })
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
    const result = await client.call<RpcResultByMethod['bots.avatar.upload']>(
      'bots.avatar.upload',
      params,
      {
        requestSelection: animated
          ? {
              paramsForStatus(raw) {
                const status = z.object({ capabilities: z.array(z.string()) }).safeParse(raw)
                if (
                  !status.success ||
                  !status.data.capabilities.includes(BOTS_AVATAR_VARIANTS_RUNTIME_CAPABILITY)
                ) {
                  throw new RuntimeClientError(
                    'incompatible_runtime',
                    'Update the Orca host before setting an animated picture.'
                  )
                }
                return params
              }
            }
          : undefined
      }
    )
    printResult(result, json, ({ bot: updated }) => `Updated the picture for ${updated.name}.`)
  },
  'bot set': async ({ flags, client, json }) => {
    const setupEdit = parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    let result: Awaited<ReturnType<typeof callBots<'bots.update'>>>
    try {
      result = await callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: { setupEdit }
      })
    } catch (error) {
      if (isUnsupportedSetupEditError(error)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The host running this bot is on an older Orca build that does not support validated bot setup edits yet. Update Orca on that host and try again.'
        )
      }
      throw error
    }
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
