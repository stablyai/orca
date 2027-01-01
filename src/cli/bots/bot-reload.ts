// `orca bot reload`: cleanly retires idle warm child process(es) for a bot (or defers while busy).
import { readInjectedBotToken } from '#shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { BOTS_RELOAD_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { BotReloadResult } from '#shared/rpc-contract/bots-rpc-results'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import { getPresentStringFlag } from '../arguments/flags'
import { callerChat } from '../automations/automation-caller-chat'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { parseHostStatusCapabilities } from './bot-create'

function formatBotReload(result: BotReloadResult): string {
  const reloaded = result.chats.filter((chat) => chat.status === 'reloaded').length
  const deferred = result.chats.filter((chat) => chat.status === 'deferred').length
  if (result.status === 'deferred') {
    const parts = [
      `${deferred} busy ${deferred === 1 ? 'chat' : 'chats'} will retire once idle`,
      ...(reloaded > 0 ? [`${reloaded} idle ${reloaded === 1 ? 'chat' : 'chats'} retired now`] : [])
    ]
    return `Deferred reload for ${result.bot}: ${parts.join('; ')}.`
  }
  if (result.status === 'reloaded') {
    return `Reloaded ${result.bot}: retired ${reloaded} idle ${reloaded === 1 ? 'chat' : 'chats'}. The next turn will launch a fresh agent process.`
  }
  return `${result.bot} has no running chat process; the next turn will launch a fresh agent process.`
}

export const BOT_RELOAD_HANDLERS: Record<string, CommandHandler> = {
  'bot reload': async ({ flags, client, json }) => {
    const bot = getPresentStringFlag(flags, 'bot')
    const chatId = getPresentStringFlag(flags, 'chat')
    const botToken = !client.isRemote ? readInjectedBotToken() : undefined
    const params: RpcSendParams<'bots.reload'> = {
      ...callerChat(),
      ...(bot ? { bot } : {}),
      ...(chatId ? { chatId } : {}),
      ...(botToken ? { botToken } : {})
    }
    const result = await client.call('bots.reload', params, {
      requestSelection: {
        paramsForStatus: (raw) => {
          const capabilities = parseHostStatusCapabilities(raw)
          if (capabilities === null) {
            throw new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca host returned an invalid status response.'
            )
          }
          if (!capabilities.includes(BOTS_RELOAD_RUNTIME_CAPABILITY)) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'This Orca host does not support reloading bots yet. Update Orca there and try again.'
            )
          }
          return params
        }
      }
    })
    printResult(result, json, formatBotReload)
  }
}
