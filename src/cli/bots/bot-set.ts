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
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import {
  getPresentNonBlankStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
import { readCallerBot } from './caller-bot'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    invalid('Pass --agent, --model, --effort, or a combination; or --code-work, --questions.')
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

/** `--code-work` and `--questions`, `default` as null; null when neither was passed. */
function parseWorkChoices(flags: HandlerContext['flags']): BotWorkChoicesEdit | null {
  const read = (flag: string) => {
    const raw = getPresentNonBlankStringFlag(flags, flag)
    return raw === undefined ? undefined : defaultToNull(raw.toLowerCase())
  }
  const raw = { codeWork: read('code-work'), questions: read('questions') }
  if (raw.codeWork === undefined && raw.questions === undefined) {
    return null
  }
  const parsed = BotWorkChoicesEditSchema.safeParse(raw)
  if (!parsed.success) {
    invalid('Pass --code-work self, workers or default; --questions chat, needs-you or default.')
  }
  return parsed.data
}

/** An older host refuses a key it does not know; the rest of the command never reached it. */
async function onNewEnoughHost<T>(write: Promise<T>): Promise<T> {
  try {
    return await write
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      error.code === 'invalid_argument' &&
      /unrecognized key.*(setupEdit|codeWork|questions)/i.test(error.message)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'The host running this bot is on an older Orca build that does not support this setting yet. Update Orca on that host and try again.'
      )
    }
    throw error
  }
}

function savedChoices(who: string, { codeWork, questions }: BotWorkChoicesEdit): string {
  const state = (value: string | null, on: string) =>
    value === null ? 'as the default' : value === on ? 'on' : 'off'
  const saved = [
    codeWork !== undefined &&
      `"${BOT_WORK_CHOICE_NAMES.codeWork}" is ${state(codeWork, 'workers')}`,
    questions !== undefined &&
      `"${BOT_WORK_CHOICE_NAMES.questions}" is ${state(questions, 'needs-you')}`
  ].filter(Boolean)
  return `Saved for ${who}: ${saved.join(', ')}. Open chats follow from their next message; running workers finish and open items stay. If someone asked you for this in chat, tell them in one line what changed.`
}

/** Saves how one bot works, or with `--all-bots` how every bot without its own answer does. */
async function setWorkChoices(
  { flags, client, json }: HandlerContext,
  choices: BotWorkChoicesEdit
): Promise<void> {
  if (['agent', 'model', 'effort'].some((flag) => flags.has(flag))) {
    invalid('Set --code-work and --questions apart from --agent, --model and --effort.')
  }
  const name = getPresentNonBlankStringFlag(flags, 'bot')
  if (flags.has('all-bots')) {
    if (name || Object.values(choices).includes(null)) {
      invalid('--all-bots takes no --bot, and self|workers or chat|needs-you, not default.')
    }
    const result = await client.call('settings.update', {
      botCodeWork: choices.codeWork,
      botQuestions: choices.questions
    })
    printResult(result, json, () => savedChoices('every bot without its own answer', choices))
    return
  }
  const bot = name ? await findBot(client, name) : await readCallerBot(client)
  if (!bot) {
    invalid('Pass --bot <name>, or --all-bots.')
  }
  const botToken = !client.isRemote ? readInjectedBotToken() : undefined
  const result = await callBots(client, 'bots.update', {
    botId: bot.id,
    ...(botToken ? { botToken } : {}),
    updates: choices
  })
  printResult(result, json, (value) => savedChoices(value.bot.name, choices))
}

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
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const choices = parseWorkChoices(flags)
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    const setupEdit = parseBotSetSetupEdit(flags)
    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const result = await onNewEnoughHost(
      callBots(client, 'bots.update', {
        botId: bot.id,
        ...(botToken ? { botToken } : {}),
        updates: { setupEdit }
      })
    )
    printResult(result, json, ({ bot: updated }) => {
      const model = updated.launch?.model ?? 'the default model'
      const effort = updated.launch?.options?.effort
      return `Updated ${updated.name}'s default for future chats and automations to ${updated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
    })
  }
}
