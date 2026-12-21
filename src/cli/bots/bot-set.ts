import { BOT_AGENTS, BOT_HELD_BACK_AGENTS, isBotAgent, type Bot } from '../../shared/bot-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BotSetupEditSchema, type BotSetupEdit } from '../../shared/rpc-contract/bots-params'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots, findBot } from './bot'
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

function parseBotSetSetupEdit(flags: Map<string, string | boolean>): BotSetupEdit | undefined {
  const rawAgent = getPresentNonBlankStringFlag(flags, 'agent')
  const rawModel = getPresentNonBlankStringFlag(flags, 'model')
  const rawEffort = getPresentNonBlankStringFlag(flags, 'effort')
  if (rawAgent === undefined && rawModel === undefined && rawEffort === undefined) {
    return undefined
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

const formatLaunchUpdate = (launchUpdated: Bot): string => {
  const model = launchUpdated.launch?.model ?? 'the default model'
  const effort = launchUpdated.launch?.options?.effort
  return `Updated ${launchUpdated.name}'s default for future chats and automations to ${launchUpdated.agent} with ${model}${effort ? ` (effort ${effort})` : ''}. On hosts that sync bot settings to open chats, chats using its defaults switch on their next turn.`
}

export const BOT_SET_HANDLERS: Record<string, CommandHandler> = {
  'bot set': async ({ flags, client, json }) => {
    const setupEdit = parseBotSetSetupEdit(flags)
    const avatarPath = flags.has('avatar') ? getOptionalStringFlag(flags, 'avatar') : undefined
    if (flags.has('avatar') && !avatarPath) {
      invalid('Missing --avatar <path-to-png>.')
    }
    if (setupEdit === undefined && avatarPath === undefined) {
      invalid('Pass --agent, --model, --effort, --avatar, or a combination.')
    }
    // The picture is read and checked here, before anything is written.
    const png = avatarPath ? botAvatarUploadPng(await readBotAvatarFile(avatarPath)) : undefined

    const bot = await findBot(client, getRequiredStringFlag(flags, 'bot'))
    if (png) {
      await assertBotAvatarUploadSupported(client)
    }
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    let launchResult: Awaited<ReturnType<typeof callBots<{ bot: Bot }>>> | undefined
    if (setupEdit) {
      try {
        launchResult = await callBots<{ bot: Bot }>(client, 'bots.update', {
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
    }
    // A launch write leaves the picture's revision alone, so the one read above still guards it.
    let avatarResult: Awaited<ReturnType<typeof uploadBotAvatarPng>> | undefined
    if (png) {
      try {
        avatarResult = await uploadBotAvatarPng(client, bot, png)
      } catch (error) {
        if (launchResult) {
          const appliedLine = formatLaunchUpdate(launchResult.result.bot)
          const code = error instanceof RuntimeClientError ? error.code : 'internal_error'
          const message = error instanceof Error ? error.message : String(error)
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
    const result = avatarResult ?? launchResult!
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
