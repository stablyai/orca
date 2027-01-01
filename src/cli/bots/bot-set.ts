import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import { errorMessage } from '#shared/errors/error-message'
import { BOT_AGENTS, type Bot } from '#shared/bot-types'
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  BOT_WORK_CHOICE_NAMES,
  type BotWorkChoicesEdit,
  BotWorkChoicesEditSchema
} from '#shared/bots/settings/bot-work-choices'
import { BotSetupEditSchema, type BotSetupEdit } from '#shared/rpc-contract/bots-params'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveBotAgentId } from './bot-agent-id'
import { callBots, findBot } from './bot-client'
import { readCallerBot } from './caller-bot'
import {
  assertBotAvatarUploadSupported,
  botAvatarUploadPng,
  readBotAvatarFile,
  uploadBotAvatarPng
} from './bot-avatar-file'

const defaultToNull = (value: string) => (value.toLowerCase() === 'default' ? null : value)
function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

async function parseBotSetSetupEdit({
  flags,
  client
}: Pick<HandlerContext, 'flags' | 'client'>): Promise<BotSetupEdit | undefined> {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    return undefined
  }
  if (rawAgent === 'bot') {
    invalid(`--agent bot is only for bot automations; pass one of: ${BOT_AGENTS.join(', ')}.`)
  }
  const parsed = BotSetupEditSchema.safeParse({
    ...(rawAgent !== undefined ? { agent: await resolveBotAgentId(client, rawAgent) } : {}),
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
  if (['agent', 'model', 'effort', 'avatar'].some((flag) => flags.has(flag))) {
    invalid('Set --code-work and --questions apart from --agent, --model, --effort and --avatar.')
  }
  const name = getPresentNonBlankStringFlag(flags, 'bot')
  if (flags.has('all-bots')) {
    if (name || Object.values(choices).includes(null)) {
      invalid('--all-bots takes no --bot, and self|workers or chat|needs-you, not default.')
    }
    const result = await client.call<RpcResultByMethod['settings.update']>('settings.update', {
      botCodeWork: choices.codeWork,
      botQuestions: choices.questions
    } satisfies RpcSendParamsExcept<'settings.update', 'botCodeWork' | 'botQuestions'>)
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

const formatLaunchUpdate = (launchUpdated: Bot): string => {
  const model = launchUpdated.launch?.model ?? 'the default model'
  const effort = launchUpdated.launch?.options?.effort
  return `Updated ${launchUpdated.name}'s default for future chats and automations to ${launchUpdated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async (ctx) => {
    const { flags, client, json } = ctx
    const choices = parseWorkChoices(flags)
    if (choices) {
      await onNewEnoughHost(setWorkChoices(ctx, choices))
      return
    }
    if (flags.has('all-bots')) {
      invalid('--all-bots only goes with --code-work or --questions.')
    }
    const setupEdit = await parseBotSetSetupEdit(ctx)
    const avatarPath = flags.has('avatar') ? getOptionalStringFlag(flags, 'avatar') : undefined
    if (flags.has('avatar') && !avatarPath) {
      invalid('Missing --avatar <path-to-png>.')
    }
    if (setupEdit === undefined && avatarPath === undefined) {
      invalid('Pass --agent, --model, --effort, --avatar, --code-work, or --questions.')
    }
    // The picture is read and checked here, before anything is written.
    const png = avatarPath ? botAvatarUploadPng(await readBotAvatarFile(avatarPath)) : undefined

    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    if (png) {
      await assertBotAvatarUploadSupported(client)
    }
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const launchResult = setupEdit
      ? await onNewEnoughHost(
          callBots(client, 'bots.update', {
            botId: bot.id,
            ...(botToken ? { botToken } : {}),
            updates: { setupEdit }
          })
        )
      : undefined
    // A launch write leaves the picture's revision alone, so the one read above still guards it.
    let avatarResult: Awaited<ReturnType<typeof uploadBotAvatarPng>> | undefined
    if (png) {
      try {
        avatarResult = await uploadBotAvatarPng(client, bot, png)
      } catch (error) {
        if (launchResult) {
          const appliedLine = formatLaunchUpdate(launchResult.result.bot)
          const code = error instanceof RuntimeClientError ? error.code : 'internal_error'
          const message = errorMessage(error)
          throw new RuntimeClientError(code, `${appliedLine}\nPicture upload failed: ${message}`, {
            appliedSetup: { bot: launchResult.result.bot },
            ...(error instanceof RuntimeClientError && error.data !== undefined
              ? { uploadErrorData: error.data }
              : {})
          })
        }
        throw error
      }
    }
    const result = avatarResult ?? launchResult
    if (!result) {
      invalid('No bot changes were requested.')
    }
    printResult(result, json, ({ bot: updated }) => {
      const lines: string[] = []
      if (launchResult) {
        lines.push(formatLaunchUpdate(launchResult.result.bot))
      }
      if (avatarResult) {
        lines.push(`Set ${updated.name}'s picture.`)
      }
      return lines.join('\n')
    })
  }
}
