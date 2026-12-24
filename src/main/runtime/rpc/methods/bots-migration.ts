// Orca-to-Orca bot migration RPC methods: `bots.export` and `bots.import`.
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  BotMigrationExportParams,
  BotMigrationImportParams
} from '../../../../shared/rpc-contract/bots-migration-params'
import {
  botMessageBody,
  requireStructuredHost,
  runtimeBotChats
} from '../../../bots/bot-chat-session'
import { botsRootFolder } from '../../../bots/bot-home'
import { exportBotMigrationBundle } from '../../../bots/bot-migration-export'
import { importBotMigrationBundle } from '../../../bots/bot-migration-import'
import { readHomeChatJournalItems } from '../../../bots/bot-migration-transcript'
import { botOfCaller } from '../../../bots/bot-of-caller'
import { sessionCallerOf } from '../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../core'
import { readBotChats } from './bots-chats'

function refuseBotChatCaller(context: RpcContext, refusal: string): void {
  const sessionId = sessionCallerOf(context.orchestrationCaller)?.sessionId
  if (sessionId && botOfCaller(context.runtime, sessionId, context.pairedDeviceId)) {
    throw new InvalidArgumentError(refusal)
  }
}

export const BOT_MIGRATION_METHODS = [
  defineMethod({
    name: 'bots.export',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMigrationExportParams,
    handler: async ({ bot: selector, maxFileBytes }, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      refuseBotChatCaller(
        context,
        'Run `orca bot export` from your own terminal, not from a bot chat.'
      )
      const key = selector.toLowerCase()
      const bot =
        runtime.bots.list().find((entry) => entry.id === selector) ??
        runtime.bots.list().find((entry) => entry.name.toLowerCase() === key)
      if (!bot) {
        throw new InvalidArgumentError(`No bot named ${selector}.`)
      }
      const automations = runtime.listAutomationsForScope({}).automations
      let homeChatItems: readonly AgentJournalRenderItem[] = []
      let homeChatTruncated = false
      if (bot.chatSessionId) {
        try {
          const host = await requireStructuredHost(runtime)
          const reads = await host.journalReads(bot.chatSessionId)
          const read = await readHomeChatJournalItems(reads)
          homeChatItems = read.items
          homeChatTruncated = read.truncated
        } catch {
          homeChatItems = []
        }
      }
      const activeChats = await readBotChats(runtime, bot, null, false).catch(() => [])
      const bundle = await exportBotMigrationBundle({
        bot,
        automations,
        itemsStore: runtime.botItems.store(),
        homeChatItems,
        ...(homeChatTruncated ? { homeChatTruncated: true } : {}),
        activeChats,
        ...(maxFileBytes !== undefined ? { maxFileBytes } : {})
      })
      return { bundle }
    }
  }),
  defineMethod({
    name: 'bots.import',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMigrationImportParams,
    handler: async ({ bundle, name, agent, enableAutomations, dryRun, noHandoff }, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      refuseBotChatCaller(
        context,
        'Run `orca bot import` from your own terminal, not from a bot chat.'
      )
      const report = await importBotMigrationBundle(
        {
          bots: runtime.bots,
          botsRoot: () => botsRootFolder(),
          createAutomation: async (input) => {
            const automation = await runtime.createAutomation(input)
            return { id: automation.id }
          },
          itemsStore: runtime.botItems.store(),
          homeChatId: (bot) => bot.chatSessionId ?? `bot-home:${bot.id}`,
          hasHandoffBeenPosted: async (bot, message) => {
            if (!bot.chatSessionId) {
              return false
            }
            try {
              const host = await requireStructuredHost(runtime)
              const reads = await host.journalReads(bot.chatSessionId)
              const fingerprints = await reads.sendFingerprints()
              const expected = agentSessionSendBodyFingerprint(
                bot.chatSessionId,
                botMessageBody(message)
              )
              return fingerprints.some((entry) => entry.fingerprint === expected)
            } catch {
              return false
            }
          },
          postHandoffToHomeChat: async (bot, message) => {
            const { outcome } = await runtimeBotChats(runtime).sendToChat(bot.id, 'owner', message)
            if (outcome.kind === 'refused') {
              throw new Error(outcome.refusal.message)
            }
          }
        },
        bundle,
        {
          ...(name !== undefined ? { name } : {}),
          ...(agent !== undefined ? { agent } : {}),
          ...(enableAutomations !== undefined ? { enableAutomations } : {}),
          ...(dryRun !== undefined ? { dryRun } : {}),
          ...(noHandoff !== undefined ? { noHandoff } : {})
        }
      )
      if (!dryRun) {
        runtime.notifyMcpServersChanged?.()
      }
      return { report }
    }
  })
] as const
