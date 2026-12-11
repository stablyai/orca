// Carry a bot's Permissions choice into its existing Home chats, through the composer pill's own path.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode,
  newChatPermissionModeForSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { botHomes } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { requireStructuredHost } from './bot-structured-host'

type HomePermissionRuntime = Pick<
  OrcaRuntimeService,
  'bots' | 'ensureStructuredAgentSessionHost' | 'requireStore'
>

const permissionSyncQueues = new Map<string, Promise<void>>()

/** A Home chat keeps the mode it started with; the owner's pick on the bot's page replaces it, as
 *  picking it in that chat would. Serialized per bot and re-read inside, so the latest pick wins. */
export function syncBotHomePermission(runtime: HomePermissionRuntime, botId: string) {
  return applyBotHomePermission(runtime, botId, false)
}

/** `followOnly`: a Default bot's Homes that still follow its default, on an installed host. */
function applyBotHomePermission(
  runtime: HomePermissionRuntime,
  botId: string,
  followOnly: boolean
): Promise<void> {
  return runKeyedSerializedOperation(permissionSyncQueues, botId, async () => {
    try {
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (!bot || (followOnly && bot.permissionMode)) {
        return
      }
      const mode = bot.permissionMode
        ? newChatPermissionMode(bot.agent, bot.permissionMode)
        : newChatPermissionModeForSettings(bot.agent, runtime.requireStore().getSettings())
      if (!mode) {
        return
      }
      // A reset to Default follows from the next pass unless every Home takes it here.
      if (!followOnly && !bot.permissionMode) {
        await runtime.bots.setHomePermissionFollowed(bot.id, undefined)
      }
      const installed = getStructuredAgentSessionHost()
      const host: StructuredAgentSessionHost | null = followOnly
        ? installed
        : await requireStructuredHost(runtime)
      if (!host || host.deps.store.readOnly) {
        return
      }
      const { store } = host.deps
      // Homes from before this was tracked take the default once.
      const followed = followOnly ? bot.homePermissionFollowed : undefined
      let applied = true
      for (const { sessionId } of botHomes(bot)) {
        const record =
          store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
            ? null
            : store.getRecord(sessionId)
        if (
          record?.provider !== bot.agent ||
          record.permissionMode === mode ||
          (followed !== undefined && record.permissionMode !== followed)
        ) {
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
          applied = false
          console.warn('[bots] could not apply the bot permission to its Home chat', botId, result)
        }
      }
      if (!bot.permissionMode && applied) {
        await runtime.bots.setHomePermissionFollowed(bot.id, mode)
      }
    } catch (error: unknown) {
      console.warn('[bots] could not apply the bot permission to its Home chats', botId, error)
    }
  })
}

const PERMISSION_DEFAULT_SETTINGS = [
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatPermissionMode'
] as const satisfies readonly (keyof GlobalSettings)[]

/** A bot on Default runs its Home chats on the Settings default as it is now, not as it was when
 *  each chat started; a Home whose mode was picked in the chat keeps it. Runs at the chat host's
 *  start, for Homes made under an older default, and on every change to the default. */
export async function syncDefaultBotHomePermissions(runtime: HomePermissionRuntime): Promise<void> {
  await Promise.all(
    runtime.bots
      .list()
      .filter((bot) => !bot.permissionMode && botHomes(bot).length > 0)
      .map((bot) => applyBotHomePermission(runtime, bot.id, true))
  )
}

/** Moves Default bots' Home chats with the Settings default. Before the chat host installs there is
 *  nothing to move; its start pass applies the default then. */
export function followBotPermissionDefault(
  runtime: HomePermissionRuntime,
  onSettingsChanged: RuntimeStore['onSettingsChanged']
): void {
  onSettingsChanged?.((updates) => {
    if (PERMISSION_DEFAULT_SETTINGS.some((key) => key in updates)) {
      void syncDefaultBotHomePermissions(runtime)
    }
  })
}
