// Carry a bot's Permissions choice into its existing Home chats, through the composer pill's own path.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode,
  newChatPermissionModeForSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { botHomes } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from './bot-structured-host'

const permissionSyncQueues = new Map<string, Promise<void>>()

/** A Home chat keeps the mode it started with; the owner's pick on the bot's page replaces it, as
 *  picking it in that chat would. Serialized per bot and re-read inside, so the latest pick wins. */
export function syncBotHomePermission(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'ensureStructuredAgentSessionHost' | 'requireStore'>,
  botId: string
): Promise<void> {
  return runKeyedSerializedOperation(permissionSyncQueues, botId, async () => {
    try {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (!bot) {
        return
      }
      const settings = bot.permissionMode ? null : runtime.requireStore().getSettings()
      const host = await requireStructuredHost(runtime)
      const { store } = host.deps
      for (const { sessionId } of botHomes(bot)) {
        const record =
          store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
            ? null
            : store.getRecord(sessionId)
        if (!record) {
          continue
        }
        // An in-chat agent switch keeps the session, so map the pick to the chat's current agent.
        const mode = bot.permissionMode
          ? newChatPermissionMode(record.provider, bot.permissionMode)
          : newChatPermissionModeForSettings(record.provider, settings)
        if (!mode || record.permissionMode === mode) {
          continue
        }
        const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
        const result = await host.mutations.setOption(
          { callerKey: `bot:${bot.id}` },
          {
            // The read fence: a chat that switched agents since refuses the pick.
            envelope: {
              sessionId,
              clientOperationId: mintAgentSessionOperationId(Date.now()),
              expectedRuntimeFence: record.lease.runtimeFence,
              payloadFingerprint: computeAgentSessionPayloadFingerprint({
                method: 'agentSession.setOption',
                sessionId,
                fields
              })
            },
            ...fields
          }
        )
        if (!result.ok) {
          console.warn('[bots] could not apply the bot permission to its Home chat', botId, result)
        }
      }
    } catch (error: unknown) {
      console.warn('[bots] could not apply the bot permission to its Home chats', botId, error)
    }
  })
}
