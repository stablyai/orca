// Carry a bot's Permissions choice into its existing Home chats and group seats, through the composer pill's own path.
import type { NewChatPermissionSettings } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { isAgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-values'
import type { Bot } from '#shared/bot-types'
import { botDeclaredPermissionModes } from '../bot-permission-mode'
import type { BotHomeFollowChanges } from '../core/bot-controller-store'
import {
  readBotGroupPermissionSessions,
  type BotGroupPermissionLookup,
  type BotGroupPermissionReceiptsDb
} from '../groups/bot-group-permission-sessions'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomes } from '#shared/bots/chats/bot-home-of'
import { createBotLookupIndex } from '#shared/bots/core/bot-lookup-index'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { OrchestrationDatabase } from '../../runtime/orchestration/db/orchestration-database'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'

type HomePermissionHost = {
  deps: {
    store: {
      readOnly?: boolean
      deletedChats: { hasSession(sessionId: string): boolean }
      isSessionUnreadable(sessionId: string): boolean
      getRecord(sessionId: string): {
        provider: string
        permissionMode?: string
        lease: { runtimeFence: number | null }
      } | null
    }
  }
  mutations: {
    setOption(
      caller: { callerKey: string },
      params: {
        envelope: {
          sessionId: string
          clientOperationId: string
          expectedRuntimeFence: number | null
          payloadFingerprint: string
        }
        key: string
        value: string
      }
    ): Promise<{ ok: boolean }>
  }
}

type HomePermissionRuntime = {
  parts: {
    bots: {
      records: Pick<RuntimeBotsPart['records'], 'list' | 'setHomePermissionFollowed'> & {
        setPendingAutoDowngradePermissionSync?: (botId: string, pending: boolean) => Promise<void>
      }
    }
    host: { requireStore: () => { getSettings: () => NewChatPermissionSettings } }
    orchestration: {
      getExistingOrchestrationDbForReceipts(): BotGroupPermissionReceiptsDb | null
      orchestrationDatabase?: Pick<OrchestrationDatabase, 'fileExists' | 'closedForQuit'>
    }
  }
} & ChatHostRuntime

const permissionSyncQueues = new Map<string, Promise<void>>()
const defaultPassQueue = new Map<string, Promise<void>>()
/** Counts each bot's syncs asked for: a pass drops what it found for a bot synced since it looked. */
const syncRequests = new Map<string, number>()
/** Bots whose auto-downgrade Home/group sync failed transiently and must be retried on later passes. */
const pendingAutoDowngradeSync = new Set<string>()

export function hasPendingBotHomePermissionSync(botId: string): boolean {
  return pendingAutoDowngradeSync.has(botId)
}

/** Exported for tests. */
export function resetPendingBotHomePermissionSyncForTests(): void {
  pendingAutoDowngradeSync.clear()
}

export function retryPendingBotHomePermission(
  runtime: HomePermissionRuntime,
  botId: string
): Promise<void> {
  const bot = botById(runtime.parts.bots.records, botId)
  if (!pendingAutoDowngradeSync.has(botId) && !bot?.pendingAutoDowngradePermissionSync) {
    return Promise.resolve()
  }
  return syncBotHomePermission(runtime, botId, { retryOnFailure: true })
}

async function savePendingAutoDowngradeSync(
  runtime: HomePermissionRuntime,
  botId: string,
  pending: boolean
): Promise<void> {
  try {
    await runtime.parts.bots.records.setPendingAutoDowngradePermissionSync?.(botId, pending)
  } catch (error: unknown) {
    console.warn('[bots] could not update pending auto-downgrade sync state', botId, error)
  }
}

function botById(
  bots: Pick<HomePermissionRuntime['parts']['bots']['records'], 'list'>,
  botId: string
): Bot | undefined {
  return createBotLookupIndex(() => bots.list()).byId(botId)
}

/** A Home chat or group seat keeps the mode it started with; the owner's pick on the bot's page
 *  replaces it, as picking it in that chat would. Serialized per bot and re-read inside, so the
 *  latest pick wins. */
export function syncBotHomePermission(
  runtime: HomePermissionRuntime,
  botId: string,
  options?: { retryOnFailure?: boolean; hostOverride?: HomePermissionHost }
) {
  syncRequests.set(botId, (syncRequests.get(botId) ?? 0) + 1)
  return runKeyedSerializedOperation(permissionSyncQueues, botId, async () => {
    const request = syncRequests.get(botId)
    const bot = botById(runtime.parts.bots.records, botId)
    if (!bot || bot.deleting) {
      pendingAutoDowngradeSync.delete(botId)
      return
    }
    const { changes, incomplete } = await applyBotPermission(
      runtime,
      bot,
      false,
      readBotGroupPermissionSessions(runtime),
      options?.hostOverride
    )
    if (!bot.permissionMode) {
      pendingAutoDowngradeSync.delete(bot.id)
      if (bot.pendingAutoDowngradePermissionSync) {
        await savePendingAutoDowngradeSync(runtime, bot.id, false)
      }
      await saveFollowed(runtime, new Map([[bot.id, changes]]))
    } else if (bot.permissionMode === 'full-access') {
      pendingAutoDowngradeSync.delete(bot.id)
      if (bot.pendingAutoDowngradePermissionSync) {
        await savePendingAutoDowngradeSync(runtime, bot.id, false)
      }
    } else if (
      options?.retryOnFailure ||
      pendingAutoDowngradeSync.has(bot.id) ||
      bot.pendingAutoDowngradePermissionSync
    ) {
      if (incomplete) {
        pendingAutoDowngradeSync.add(bot.id)
        if (!bot.pendingAutoDowngradePermissionSync) {
          await savePendingAutoDowngradeSync(runtime, bot.id, true)
        }
      } else if (syncRequests.get(bot.id) === request) {
        pendingAutoDowngradeSync.delete(bot.id)
        if (bot.pendingAutoDowngradePermissionSync) {
          await savePendingAutoDowngradeSync(runtime, bot.id, false)
        }
      }
    }
  })
}

/** `followOnly`: a Default bot's Homes and seats that still follow its default, on an installed
 *  host. A bot on Default records, per chat, the mode it gave each; a reset to Default makes every
 *  one follow. */
async function applyBotPermission(
  runtime: HomePermissionRuntime,
  bot: Bot,
  followOnly: boolean,
  groupLookup: BotGroupPermissionLookup,
  hostOverride?: HomePermissionHost
): Promise<{ changes: BotHomeFollowChanges; incomplete: boolean }> {
  const groupSessionIds = groupLookup.byBotId.get(bot.id) ?? []
  // A reset to Default makes every chat follow; a Home with no entry takes the default next pass.
  const changes: BotHomeFollowChanges = {
    ...(followOnly ? {} : { replace: true as const }),
    entries: {},
    ...(groupLookup.readable ? { activeGroupSessionIds: groupSessionIds } : {})
  }
  let incomplete = !groupLookup.readable
  try {
    const settings = runtime.parts.host.requireStore().getSettings()
    const host: HomePermissionHost | null =
      hostOverride ??
      (followOnly
        ? getStructuredAgentSessionHost()
        : await (await import('../hosts/bot-structured-host')).requireStructuredHost(runtime))
    if (!host || host.deps.store.readOnly) {
      return { changes, incomplete: true }
    }
    const [
      { configuredChatPermissionMode },
      { isAgentFullAccessBlocked },
      { resolveCompatiblePermissionMode }
    ] = await Promise.all([
      import('#shared/agent-launch/permissions/agent-chat-permission-mode'),
      import('#shared/agent-launch/permissions/agent-full-access-policy'),
      import('../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff')
    ])
    const { store } = host.deps
    const sessionIds = [
      ...new Set([...botHomes(bot).map((home) => home.sessionId), ...groupSessionIds])
    ]
    for (const sessionId of sessionIds) {
      if (store.deletedChats.hasSession(sessionId)) {
        continue
      }
      if (store.isSessionUnreadable(sessionId)) {
        incomplete = true
        continue
      }
      const record = store.getRecord(sessionId)
      const entry = followOnly ? bot.homePermissionFollowed?.[sessionId] : undefined
      if (!record || entry === 'picked') {
        continue
      }
      const mode = configuredChatPermissionMode(
        record.provider,
        bot.permissionMode,
        settings,
        botDeclaredPermissionModes(settings, record.provider)
      )
      if (!mode) {
        continue
      }
      // A seat first seen with no entry follows only if already on the default; any other mode may be
      // a pick made before seats were followed, so it keeps it.
      if (followOnly && entry === undefined && isBotGroupMemberSession(sessionId)) {
        changes.entries[sessionId] = record.permissionMode === mode ? mode : 'picked'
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
      // No chat can be moved to Full access while the team blocks it; this one follows once it can.
      if (mode === 'full-access' && record.permissionMode !== mode && isAgentFullAccessBlocked()) {
        const current = record.permissionMode
        changes.entries[sessionId] = isAgentChatPermissionChoice(current) ? current : null
        continue
      }
      const moved =
        record.permissionMode === mode || (await setChatMode(host, bot, sessionId, record, mode))
      if (!moved) {
        incomplete = true
      }
      changes.entries[sessionId] = moved ? mode : null
    }
  } catch (error: unknown) {
    incomplete = true
    console.warn(
      '[bots] could not apply the bot permission to its Home chats and seats',
      bot.id,
      error
    )
  }
  return { changes, incomplete }
}

async function saveFollowed(
  runtime: {
    parts: {
      bots: { records: Pick<RuntimeBotsPart['records'], 'setHomePermissionFollowed'> }
    }
  },
  changes: ReadonlyMap<string, BotHomeFollowChanges>
): Promise<void> {
  try {
    await runtime.parts.bots.records.setHomePermissionFollowed(changes)
  } catch (error: unknown) {
    console.warn('[bots] could not record the Home chats and seats permission', error)
  }
}

export type NewBotGroupSeatPermissions = {
  /** Call as each seat starts: its mode may be changed while other rooms start. */
  record(bot: Bot, sessionId: string): void
  /** Call once the roster naming the seats is saved; a failed join saves nothing. */
  save(): void
}

/** Default bots' new seats record the mode each started on, as a new Home does, so they follow the
 *  default; one left unrecorded is adopted conservatively by the next pass. Never throws. */
export function newBotGroupSeatPermissions(runtime: {
  parts: { bots: Pick<RuntimeBotsPart, 'records'> }
}): NewBotGroupSeatPermissions {
  const modes = new Map<string, BotHomeFollowChanges>()
  return {
    record(bot, sessionId) {
      if (bot.permissionMode) {
        return
      }
      try {
        const mode =
          getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId)?.permissionMode
        if (isAgentChatPermissionChoice(mode)) {
          const seats = modes.get(bot.id) ?? { entries: {} }
          seats.entries[sessionId] = mode
          modes.set(bot.id, seats)
        }
      } catch (error: unknown) {
        console.warn('[bots] could not read the new group seat permission', bot.id, error)
      }
    },
    save() {
      if (modes.size === 0) {
        return
      }
      // Not awaited: the save waits on the bot controller, whose delete waits on the group's queue.
      const saved = saveFollowed(runtime, modes)
      // A pass that reads the new roster waits for it, or would take these seats as picked.
      for (const botId of modes.keys()) {
        void runKeyedSerializedOperation(permissionSyncQueues, botId, () => saved)
      }
    }
  }
}

async function setChatMode(
  host: HomePermissionHost,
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
    import('#shared/agent-launch/permissions/agent-chat-permission-mode'),
    import('#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'),
    import('../../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id')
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
    console.warn('[bots] could not apply the bot permission to its chat', bot.id, sessionId, result)
  }
  return result.ok
}

/** A Default bot's Home or seat picked in that chat, by anyone but the bot's own sync, keeps that mode. */
export function noteBotPermissionPicked(
  bots: Pick<
    HomePermissionRuntime['parts']['bots']['records'],
    'list' | 'setHomePermissionFollowed'
  >,
  sessionId: string,
  callerKey: string,
  resolveGroupMemberBotId: (sessionId: string) => string | undefined
): void {
  try {
    // The bot's own sync writes only its own Homes and seats, so its writes skip the lookups below.
    const own = callerKey.startsWith('bot:') ? botById(bots, callerKey.slice(4)) : undefined
    if (
      own &&
      (isBotGroupMemberSession(sessionId) ||
        botHomes(own).some((home) => home.sessionId === sessionId))
    ) {
      return
    }
    const memberBotId = resolveGroupMemberBotId(sessionId)
    const bot =
      (memberBotId ? botById(bots, memberBotId) : undefined) ??
      bots.list().find((entry) => botHomes(entry).some((home) => home.sessionId === sessionId))
    if (!bot || bot.permissionMode) {
      return
    }
    void bots
      .setHomePermissionFollowed(new Map([[bot.id, { entries: { [sessionId]: 'picked' } }]]))
      .catch((error: unknown) =>
        console.warn('[bots] could not record a chat permission pick', bot.id, error)
      )
  } catch (error: unknown) {
    // Runs inside the pick's commit, which must not fail on its account.
    console.warn('[bots] could not record a chat permission pick', error)
  }
}

const PERMISSION_DEFAULT_SETTINGS = [
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'nativeChatPermissionMode'
] as const satisfies readonly (keyof GlobalSettings)[]

/** A bot on Default runs its Home chats and group seats on the Settings default as it is now, not
 *  as it was when each chat started; one whose mode was picked in the chat keeps it. Runs at the
 *  chat host's start, for chats made under an older default, and on every change to the default. */
export function syncDefaultBotHomePermissions(
  runtime: HomePermissionRuntime,
  options?: { hostOverride?: HomePermissionHost }
): Promise<void> {
  // Whole passes in turn, through their save: a pass must not read entries the last one has yet to save.
  return runKeyedSerializedOperation(defaultPassQueue, 'pass', () =>
    defaultPass(runtime, options?.hostOverride)
  )
}

async function defaultPass(
  runtime: HomePermissionRuntime,
  hostOverride?: HomePermissionHost
): Promise<void> {
  // Retry bots whose auto-downgrade Home/group sync failed or couldn't verify group seats, including across restarts.
  const pendingIds = new Set<string>(pendingAutoDowngradeSync)
  for (const bot of runtime.parts.bots.records.list()) {
    if (
      bot.pendingAutoDowngradePermissionSync &&
      bot.permissionMode &&
      bot.permissionMode !== 'full-access'
    ) {
      pendingIds.add(bot.id)
    }
  }
  for (const botId of pendingIds) {
    await syncBotHomePermission(runtime, botId, { retryOnFailure: true, hostOverride })
  }
  const defaults = runtime.parts.bots.records.list().filter((bot) => !bot.permissionMode)
  if (defaults.length === 0) {
    return
  }
  const groupLookup = readBotGroupPermissionSessions(runtime)
  const found = await Promise.all(
    defaults
      .filter((bot) => botHomes(bot).length > 0 || groupLookup.byBotId.has(bot.id))
      .map((listed) =>
        runKeyedSerializedOperation(permissionSyncQueues, listed.id, async () => {
          const bot = botById(runtime.parts.bots.records, listed.id)
          if (!bot || bot.permissionMode) {
            return null
          }
          const requests = syncRequests.get(bot.id)
          const { changes } = await applyBotPermission(
            runtime,
            bot,
            true,
            groupLookup,
            hostOverride
          )
          return {
            bot,
            requests,
            changes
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

/** Moves Default bots' Home chats and group seats with the Settings default. Before the chat host installs there is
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
