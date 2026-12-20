// Carry a bot's Permissions choice into its existing Home chats, through the composer pill's own path.
import type { Bot } from '../../shared/bot-types'
import type { BotHomeFollowChanges } from './bot-controller-store'
import { readBotGroupPermissionSessions } from './bot-group-permission-sessions'
import { botHomes } from '../../shared/bots/bot-home-of'
import { createBotLookupIndex } from '../../shared/bots/bot-lookup-index'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type HomePermissionRuntime = Pick<
  OrcaRuntimeService,
  'bots' | 'ensureStructuredAgentSessionHost' | 'requireStore'
> & {
  readonly getExistingOrchestrationDbForReceipts?: OrcaRuntimeService['getExistingOrchestrationDbForReceipts']
  readonly groupMemberSessionsByBot?: () =>
    | ReadonlyMap<string, readonly string[]>
    | Promise<ReadonlyMap<string, readonly string[]>>
}

const permissionSyncQueues = new Map<string, Promise<void>>()
const defaultPassQueue = new Map<string, Promise<void>>()
/** Counts each bot's syncs asked for: a pass drops what it found for a bot synced since it looked. */
const syncRequests = new Map<string, number>()

function botById(
  bots: Pick<HomePermissionRuntime['bots'], 'list'>,
  botId: string
): Bot | undefined {
  return createBotLookupIndex(() => bots.list()).byId(botId)
}

/** A Home chat keeps the mode it started with; the owner's pick on the bot's page replaces it, as
 *  picking it in that chat would. Serialized per bot and re-read inside, so the latest pick wins. */
export function syncBotHomePermission(runtime: HomePermissionRuntime, botId: string) {
  syncRequests.set(botId, (syncRequests.get(botId) ?? 0) + 1)
  return runKeyedSerializedOperation(permissionSyncQueues, botId, async () => {
    const bot = botById(runtime.bots, botId)
    if (!bot) {
      return
    }
    const groupLookup = await readBotGroupPermissionSessions(runtime)
    const changes = await applyBotHomePermission(
      runtime,
      bot,
      false,
      groupLookup.byBotId.get(bot.id) ?? [],
      groupLookup.readable
    )
    if (!bot.permissionMode) {
      await saveFollowed(runtime, new Map([[bot.id, changes]]))
    }
  })
}

/** `followOnly`: a Default bot's Homes that still follow its default, on an installed host. A bot
 *  on Default records, per Home, the mode it gave each; a reset to Default makes every Home follow. */
async function applyBotHomePermission(
  runtime: HomePermissionRuntime,
  bot: Bot,
  followOnly: boolean,
  groupSessionIds: readonly string[],
  groupSessionsReadable: boolean
): Promise<BotHomeFollowChanges> {
  // A reset to Default makes every Home follow; one with no entry takes the default next pass.
  const changes: BotHomeFollowChanges = {
    ...(followOnly ? {} : { replace: true as const }),
    entries: {},
    ...(groupSessionsReadable ? { activeGroupSessionIds: groupSessionIds } : {})
  }
  try {
    const settings = bot.permissionMode ? null : runtime.requireStore().getSettings()
    const host: StructuredAgentSessionHost | null = followOnly
      ? getStructuredAgentSessionHost()
      : await (await import('./bot-structured-host')).requireStructuredHost(runtime)
    if (!host || host.deps.store.readOnly) {
      return changes
    }
    const [
      { newChatPermissionMode, newChatPermissionModeForSettings },
      { resolveCompatiblePermissionMode }
    ] = await Promise.all([
      import('../../shared/agent-launch/permissions/agent-chat-permission-mode'),
      import('../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff')
    ])
    const { store } = host.deps
    const sessionIds = [
      ...new Set([...botHomes(bot).map((home) => home.sessionId), ...groupSessionIds])
    ]
    for (const sessionId of sessionIds) {
      const record =
        store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)
          ? null
          : store.getRecord(sessionId)
      const entry = followOnly ? bot.homePermissionFollowed?.[sessionId] : undefined
      if (!record || entry === 'picked') {
        continue
      }
      const mode = bot.permissionMode
        ? newChatPermissionMode(record.provider, bot.permissionMode)
        : newChatPermissionModeForSettings(record.provider, settings)
      if (!mode) {
        continue
      }
      // On a mode Orca didn't give it (allowing provider-handoff conversion): picked in that chat, so it keeps it.
      const expected =
        entry !== undefined
          ? (resolveCompatiblePermissionMode(record.provider, undefined, entry) ?? entry)
          : undefined
      if (expected !== undefined && record.permissionMode !== expected) {
        changes.entries[sessionId] = 'picked'
        continue
      }
      const moved =
        record.permissionMode === mode || (await setHomeMode(host, bot, sessionId, record, mode))
      changes.entries[sessionId] = moved ? mode : null
    }
  } catch (error: unknown) {
    console.warn('[bots] could not apply the bot permission to its Home chats', bot.id, error)
  }
  return changes
}

function saveFollowed(
  runtime: HomePermissionRuntime,
  changes: ReadonlyMap<string, BotHomeFollowChanges>
): Promise<void> {
  return runtime.bots
    .setHomePermissionFollowed(changes)
    .catch((error: unknown) =>
      console.warn('[bots] could not record the Home chats permission', error)
    )
}

async function setHomeMode(
  host: StructuredAgentSessionHost,
  bot: Bot,
  sessionId: string,
  record: { lease: { runtimeFence: number | null } },
  mode: string
): Promise<boolean> {
  const [
    { AGENT_CHAT_PERMISSION_MODE_OPTION_ID },
    { computeAgentSessionPayloadFingerprint },
    { mintAgentSessionOperationId }
  ] = await Promise.all([
    import('../../shared/agent-launch/permissions/agent-chat-permission-mode'),
    import('../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'),
    import('../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id')
  ])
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
  callerKey: string,
  resolveGroupMemberBotId?: (sessionId: string) => string | undefined
): void {
  try {
    // The bot's own sync, found by id, so a pass's writes skip the scan below.
    const own = callerKey.startsWith('bot:') ? botById(bots, callerKey.slice(4)) : undefined
    const memberBotId = resolveGroupMemberBotId?.(sessionId)
    if (
      own &&
      (memberBotId === own.id || botHomes(own).some((home) => home.sessionId === sessionId))
    ) {
      return
    }
    const bot =
      (memberBotId ? botById(bots, memberBotId) : undefined) ??
      bots.list().find((entry) => botHomes(entry).some((home) => home.sessionId === sessionId))
    if (!bot || bot.permissionMode) {
      return
    }
    void bots
      .setHomePermissionFollowed(new Map([[bot.id, { entries: { [sessionId]: 'picked' } }]]))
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
export function syncDefaultBotHomePermissions(runtime: HomePermissionRuntime): Promise<void> {
  // Whole passes in turn, through their save: a pass must not read entries the last one has yet to save.
  return runKeyedSerializedOperation(defaultPassQueue, 'pass', () => defaultPass(runtime))
}

async function defaultPass(runtime: HomePermissionRuntime): Promise<void> {
  const groupLookup = await readBotGroupPermissionSessions(runtime)
  const found = await Promise.all(
    runtime.bots
      .list()
      .filter(
        (bot) =>
          !bot.permissionMode &&
          (botHomes(bot).length > 0 || (groupLookup.byBotId.get(bot.id)?.length ?? 0) > 0)
      )
      .map((listed) =>
        runKeyedSerializedOperation(permissionSyncQueues, listed.id, async () => {
          const bot = botById(runtime.bots, listed.id)
          if (!bot || bot.permissionMode) {
            return null
          }
          const requests = syncRequests.get(bot.id)
          return {
            bot,
            requests,
            changes: await applyBotHomePermission(
              runtime,
              bot,
              true,
              groupLookup.byBotId.get(bot.id) ?? [],
              groupLookup.readable
            )
          }
        })
      )
  )
  // One save for the pass; a bot synced since its read saves its own.
  const changes = new Map(
    found.flatMap((entry) =>
      entry && syncRequests.get(entry.bot.id) === entry.requests
        ? [[entry.bot.id, entry.changes] as const]
        : []
    )
  )
  if (changes.size > 0) {
    await saveFollowed(runtime, changes)
  }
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
