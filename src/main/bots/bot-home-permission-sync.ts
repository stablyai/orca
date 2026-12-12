// Carry a bot's Permissions choice into its existing Home chats, through the composer pill's own path.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode,
  newChatPermissionModeForSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { computeAgentSessionPayloadFingerprint } from '../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { Bot } from '../../shared/bot-types'
import type { BotHomeFollowChanges } from './bot-controller-store'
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

/** `followOnly`: a Default bot's Homes that still follow its default, on an installed host. A bot
 *  on Default records, per Home, the mode it gave each; a reset to Default makes every Home follow. */
function applyBotHomePermission(
  runtime: HomePermissionRuntime,
  botId: string,
  followOnly: boolean
): Promise<void> {
  return runKeyedSerializedOperation(permissionSyncQueues, botId, async () => {
    const bot = runtime.bots.list().find((entry) => entry.id === botId)
    if (!bot || (followOnly && bot.permissionMode)) {
      return
    }
    const onDefault = !bot.permissionMode
    // A reset to Default makes every Home follow; one with no entry takes the default next pass.
    const changes: BotHomeFollowChanges = followOnly
      ? { entries: {} }
      : { replace: true, entries: {} }
    try {
      const mode = bot.permissionMode
        ? newChatPermissionMode(bot.agent, bot.permissionMode)
        : newChatPermissionModeForSettings(bot.agent, runtime.requireStore().getSettings())
      if (!mode) {
        return
      }
      const host: StructuredAgentSessionHost | null = followOnly
        ? getStructuredAgentSessionHost()
        : await requireStructuredHost(runtime)
      if (!host || host.deps.store.readOnly) {
        return
      }
      const { store } = host.deps
      for (const { sessionId } of botHomes(bot)) {
        const record =
          store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
            ? null
            : store.getRecord(sessionId)
        const entry = followOnly ? bot.homePermissionFollowed?.[sessionId] : undefined
        if (record?.provider !== bot.agent || entry === 'picked') {
          continue
        }
        // On a mode Orca didn't give it: picked in that chat, so it keeps it.
        if (entry !== undefined && record.permissionMode !== entry) {
          changes.entries[sessionId] = 'picked'
          continue
        }
        const moved =
          record.permissionMode === mode || (await setHomeMode(host, bot, sessionId, record, mode))
        changes.entries[sessionId] = moved ? mode : null
      }
    } catch (error: unknown) {
      console.warn('[bots] could not apply the bot permission to its Home chats', botId, error)
    } finally {
      if (onDefault) {
        await runtime.bots
          .setHomePermissionFollowed(bot.id, changes)
          .catch((error: unknown) =>
            console.warn('[bots] could not record the Home chats permission', botId, error)
          )
      }
    }
  })
}

async function setHomeMode(
  host: StructuredAgentSessionHost,
  bot: Bot,
  sessionId: string,
  record: { lease: { runtimeFence: number | null } },
  mode: string
): Promise<boolean> {
  const fields = { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: mode }
  const result = await host.mutations
    .setOption(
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
    // A write that committed before its settlement failed reads as following on the next pass.
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!result.ok) {
    console.warn('[bots] could not apply the bot permission to its Home chat', bot.id, result)
  }
  return result.ok
}

/** A Default bot's Home picked in that chat, by anyone but the bot's own sync, keeps that mode. */
export function noteBotHomePermissionPicked(
  bots: Pick<HomePermissionRuntime['bots'], 'list' | 'setHomePermissionFollowed'>,
  sessionId: string,
  callerKey: string
): void {
  try {
    const bot = bots
      .list()
      .find((entry) => botHomes(entry).some((home) => home.sessionId === sessionId))
    if (!bot || bot.permissionMode || callerKey === `bot:${bot.id}`) {
      return
    }
    void bots
      .setHomePermissionFollowed(bot.id, { entries: { [sessionId]: 'picked' } })
      .catch((error: unknown) =>
        console.warn('[bots] could not record a Home chat permission pick', bot.id, error)
      )
  } catch (error: unknown) {
    // Runs inside the pick's commit, which must not fail on its account.
    console.warn('[bots] could not record a Home chat permission pick', error)
  }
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
