// Post-delete cleanup for orchestration rows and orphaned child worker processes of a deleted bot.
import { isDeepStrictEqual } from 'node:util'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../../../shared/bot-types'
import { forEachWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import type { BotDeleteParams } from '../../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { assertBotNotProtected } from '../../../../../bots/core/bot-protection'
import { teammateTabListKey } from '../../../../../bots/team-share/teammate-rules'
import { composioSetupHomes } from '../../../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../../../google/google-setup-runs'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { leaveBotGroups } from '../../../../agent-session/bots/bot-removal'
import { workspaceConversationKeys } from '../../../../agent-session/records/agent-session-conversation-key-index'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { refuseUnsavedFolderDrafts } from '../../../../repositories/folder-workspace-deletion'
import { composioBotsOf } from '../composio/bots-composio'
import { releaseDeletedBotLinks } from './home-release'
import { forgetDeletedBotTools } from '../tools/bots-tools'
import { dropUnreadBotRequests } from '../../orchestration/messaging/bot-request-outcome'
import type { BotToolServer } from '#shared/bot-tools'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { BotDeleted, BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { stopPausedBot } from '../../../../../bots/chats/bot-pause-stop'
import { releaseHeldBotMail } from '../../../../../bots/chats/bot-paused-mail'
import { readBotToolServers } from '../../../../../bots/tools/bot-tools-file'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import {
  isGone,
  moveBotFolderToTrash,
  planBotFolder
} from '../../../../../bots/workspaces/bot-home-removal'
import {
  agentsKeepingCopies,
  botChatStartsEnded,
  deleteBotChats,
  deleteOwedCopies,
  keepOwedCopies,
  readBotChats
} from '../../../../../native-chat/chat-deletion/orca-chat-delete'
import { stopWorkerAndHelpers } from '../../orchestration/worker/worker-stop'

const MAX_CONCURRENT_WORKER_STOPS = 4

function resolveMemoizedRoot(
  sessionId: string,
  predecessor: (id: string) => string | undefined,
  memo: Map<string, string>
): string {
  const path: string[] = []
  const seen = new Set<string>()
  let cur = sessionId
  for (let prior: string | undefined; !seen.has(cur) && !memo.has(cur); cur = prior) {
    seen.add(cur)
    path.push(cur)
    prior = predecessor(cur)
    if (!prior) {
      break
    }
  }
  const resolved = memo.get(cur) ?? (isOrcaSessionId(cur) ? cur : sessionId)
  path.forEach((node) => memo.set(node, resolved))
  return resolved
}

/** Collects every known session id (and /clear root) belonging to `bot` before its home is removed. */
function collectBotSessionIds(
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>
): string[] {
  const ids = new Set<string>()
  const hostStore = getStructuredAgentSessionHost()?.deps.store
  const reader = hostStore ? null : readAgentSessionRecordStore()
  const source = hostStore ?? reader
  const predecessor = source
    ? (id: string) => source.latestClearedFrom?.(id) ?? source.listClearedFrom?.(id).at(-1)
    : null
  const memo = new Map<string, string>()
  const add = (sessionId: string | null | undefined): void => {
    if (!sessionId) {
      return
    }
    ids.add(sessionId)
    if (predecessor && isOrcaSessionId(sessionId)) {
      ids.add(resolveMemoizedRoot(sessionId, predecessor, memo))
    }
  }
  add(bot.chatSessionId)
  for (const share of bot.shares ?? []) {
    if (share.kind === 'account') {
      add(share.homeSessionId)
    }
  }
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  if (hostStore && typeof hostStore.conversationIdsKeyedBy === 'function') {
    hostStore.conversationIdsKeyedBy(workspaceConversationKeys, homeKey).forEach(add)
  } else if (reader) {
    for (const record of reader.listRecords()) {
      if (record.location.workspaceId === homeKey) {
        add(record.sessionId)
      }
    }
  }
  return [...ids]
}

/** Prunes deleted-bot orchestration rows and stops orphaned worker dispatches without deleting worktrees. */
export async function cleanupDeletedBotOrchestration(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionIds: readonly string[]
): Promise<void> {
  const localIds: string[] = []
  const federatedIds: string[] = []
  try {
    const db = runtime.parts.orchestration.getExistingOrchestrationDb()
    if (!db) {
      return
    }
    db.botConversationActsFor.deleteBotConversationActsFor({
      sessionIds,
      listHolderPrefix: teammateTabListKey({ botId, accountId: '' })
    })
    db.botChatShares.deleteBotChatShares(botId)
    db.botRequests.pruneSettledBotRequests(botId)
    if (sessionIds.length === 0) {
      return
    }
    for (const { id } of db.dispatches.listDispatchesCreatedByAny(
      { orcaSessionIds: sessionIds, paneKeys: [] },
      0
    )) {
      ;(db.federatedDispatches.getFederatedDispatch(id) ? federatedIds : localIds).push(id)
    }
  } catch (error) {
    console.warn('[bots] could not run deleted bot orchestration cleanup', error)
    return
  }
  if (federatedIds.length > 0) {
    void forEachWithConcurrency(federatedIds, MAX_CONCURRENT_WORKER_STOPS, async (id) => {
      await stopWorkerAndHelpers(runtime, id, {
        callerFingerprint: 'host:bot-delete',
        requestId: `bot-delete:${botId}:${id}`,
        method: 'bots.delete',
        payloadHash: botId
      }).catch(() => undefined)
    })
  }
  await forEachWithConcurrency(localIds, MAX_CONCURRENT_WORKER_STOPS, async (id) => {
    await stopWorkerAndHelpers(runtime, id, undefined).catch(() => undefined)
  })
}

/** A failed install's rollback. It signs the bot out as an owner's delete does, since one waiting
 *  behind it no longer finds the bot; a step that fails neither skips the next nor keeps the
 *  half-made bot. */
export async function discardInstalledBot(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<{ deleted: boolean }> {
  const warn = (error: unknown) => console.warn('[bots] signing out a discarded bot failed', error)
  const discarded = await runtime.parts.bots.records.discardUnfinished(
    botId,
    false,
    async (bot) => {
      await composioBotsOf(runtime).willDelete(bot.id).catch(warn)
      await forgetDeletedBotTools(runtime, bot).catch(warn)
    }
  )
  await composioBotsOf(runtime).forget(botId).catch(warn)
  return discarded
}

// Deletion has committed. A failed cleanup must not skip the rest or turn it into a failed delete.
async function cleanUpAfterDelete(label: string, run: () => unknown): Promise<boolean> {
  try {
    await run()
    return true
  } catch (error) {
    console.warn(`[bots] could not clear deleted bot ${label}`, error)
    return false
  }
}

const deletes = new Map<string, Promise<void>>()
/** Handles `bots.delete`: refuses unsaved drafts, deletes the bot, releases links, and prunes state. */
export function deleteBotHandler(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService
): Promise<BotDeleted> {
  return runKeyedSerializedOperation(deletes, params.botId, async () => {
    const existing = findBot(runtime, params.botId)
    if (existing) {
      // Refuses before any step, so a protected bot's chats, folder and sign-ins stay as they were.
      assertBotNotProtected(existing)
    }
    const cut = await settleCutDeletion(runtime, params.botId)
    if (cut) {
      return cut
    }
    const bot = findBot(runtime, params.botId)
    if (bot) {
      refuseUnsavedFolderDrafts(runtime.parts.host.requireStore(), bot.folderWorkspaceId)
    }
    return bot && params.confirmed
      ? deleteWholeBot(runtime, bot, params.confirmed)
      : deleteBotRecord(params, runtime)
  })
}

const findBot = (runtime: OrcaRuntimeService, botId: string) =>
  runtime.parts.bots.records.list().find((entry) => entry.id === botId)

async function deleteBotRecord(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService,
  /** Read before its chats and folder went. */
  before?: { sessionIds: string[]; tools?: readonly BotToolServer[] }
): Promise<BotDeleted> {
  const bot = findBot(runtime, params.botId)
  const sessionIds = before?.sessionIds ?? (bot ? collectBotSessionIds(bot) : [])
  if (bot) {
    await composioBotsOf(runtime).willDelete(bot.id)
    await forgetDeletedBotTools(runtime, bot, before?.tools)
  }
  const deleted = await runtime.parts.bots.records.delete(params)
  const cleanup = cleanUpAfterDelete('Google setup', () => googleSetupRuns().forget(params.botId))
  if (bot) {
    void cleanUpAfterDelete('workspace links', () => releaseDeletedBotLinks(runtime, bot))
    await cleanUpAfterDelete('Composio connections', () => composioBotsOf(runtime).forget(bot.id))
  }
  await cleanUpAfterDelete('unread requests', () =>
    dropUnreadBotRequests(runtime, params.botId, 'deleted')
  )
  await cleanupDeletedBotOrchestration(runtime, params.botId, sessionIds)
  await cleanUpAfterDelete('Composio setup home', () => composioSetupHomes().forget(params.botId))
  const cleared = await cleanup
  return cleared ? deleted : { ...deleted, googleSetupCleanupUnconfirmed: true }
}

/** What deleting `botId` will do now. Refuses while a worker the bot didn't start runs in its folder. */
export async function readBotDeletePlan(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<BotDeletePlan> {
  const bot = findBot(runtime, botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const bots = runtime.parts.host.requireStore().getBotsIncludingPending()
  if (
    bots.some((other) => other.id !== botId && other.folderWorkspaceId === bot.folderWorkspaceId)
  ) {
    throw new BotFailureError('deleteSharedWorkspace')
  }
  const chats = await readBotChats(runtime, bot)
  const db = runtime.parts.orchestration.getExistingOrchestrationDb()
  if (
    db?.dispatches.hasForeignWorkerIn(
      folderWorkspaceKey(bot.folderWorkspaceId),
      collectBotSessionIds(bot)
    )
  ) {
    throw new BotFailureError('deleteWorkerRunning')
  }
  return {
    shared: (bot.shares ?? []).some((share) => share.kind === 'account' && botShareUsable(share)),
    folder: await planBotFolder(runtime, bot),
    agentsKeepingCopies: agentsKeepingCopies(chats),
    chats: chats.chats.map(({ root }) => root).sort()
  }
}

/** Marked first, then the folder goes in one step: until then the bot is whole again after any refusal.
 *  Its entry goes last, so what a failure leaves is finished by deleting it again, or at the next start. */
async function deleteWholeBot(
  runtime: OrcaRuntimeService,
  bot: Bot,
  confirmed: BotDeletePlan
): Promise<BotDeleted> {
  const changedPlan = async () => {
    const plan = await readBotDeletePlan(runtime, bot.id)
    return isDeepStrictEqual(plan, confirmed) ? null : plan
  }
  let changed = await changedPlan()
  if (changed) {
    return { deleted: false, changed }
  }
  const tools = await readBotToolServers(botHomeFolder(bot)).catch(() => undefined)
  const folderGoes = confirmed.folder === 'trash' || confirmed.folder === 'recycle-bin'
  try {
    // Paused, no automation, mail or connector starts a turn; marked, nothing new begins in it.
    await markDeleting(runtime, bot, 'preparing', confirmed.chats)
    await stopPausedBot(runtime, bot)
    if (!(await botChatStartsEnded(await readBotChats(runtime, bot)))) {
      throw new BotFailureError('deleteChatsUnavailable')
    }
    refuseUnsavedFolderDrafts(runtime.parts.host.requireStore(), bot.folderWorkspaceId)
    changed = await changedPlan()
    if (!changed && folderGoes) {
      await moveBotFolderToTrash(runtime, bot)
    }
  } catch (error) {
    await keepBot(runtime, bot)
    throw error
  }
  if (changed) {
    await keepBot(runtime, bot)
    return { deleted: false, changed }
  }
  return finishBotDeletion(runtime, bot, confirmed.chats, tools)
}

const markDeleting = (
  runtime: OrcaRuntimeService,
  { id, paused }: Bot,
  phase: 'preparing' | 'finishing',
  chats: string[]
) =>
  runtime.parts.bots.records.setDeleting(id, { paused: true, deleting: { phase, chats, paused } })

async function keepBot(runtime: OrcaRuntimeService, bot: Bot): Promise<void> {
  await runtime.parts.bots.records.setDeleting(bot.id, { paused: bot.paused, deleting: undefined })
  if (!bot.paused) {
    releaseHeldBotMail(runtime, bot)
  }
}

/** Nobody waits for it. */
const cleanUpCopies = (runtime: OrcaRuntimeService, botId?: string): Promise<void> =>
  deleteOwedCopies(runtime, botId).catch((error: unknown) =>
    console.warn('[bots] could not delete the copies of chats', error)
  )

/** Every step does nothing when an earlier try already did it. Only the confirmed chats go; the bot's row
 *  goes after them, so a failure leaves a bot to delete again. */
async function finishBotDeletion(
  runtime: OrcaRuntimeService,
  bot: Bot,
  confirmedChats: string[],
  tools?: readonly BotToolServer[]
): Promise<BotDeleted> {
  const sessionIds = collectBotSessionIds(bot)
  // Its folder may be gone by now, so no longer "nothing was deleted".
  const readChats = () =>
    readBotChats(runtime, bot).catch(() => {
      throw new BotFailureError('deleteUnfinished')
    })
  await markDeleting(runtime, bot, 'finishing', confirmedChats)
  // A room closes the member's chat as it leaves, so while that chat is still there.
  await leaveBotGroups({ host: { service: runtime } }, bot.id)
  const { host, chats } = await readChats()
  await deleteBotChats(runtime, bot, {
    host,
    chats: chats.filter(({ root }) => confirmedChats.includes(root))
  })
  if ((await readChats()).chats.length > 0) {
    await keepOwedCopies(host.deps.store, bot.id)
    await keepBot(runtime, bot)
    return { deleted: false, changed: await readBotDeletePlan(runtime, bot.id) }
  }
  const deleted = await deleteBotRecord({ botId: bot.id }, runtime, { sessionIds, tools })
  void cleanUpCopies(runtime, bot.id)
  return deleted
}

/** A delete that a quit or a failure cut. Still preparing, with its folder there: nothing was deleted, and
 *  the bot stays. Otherwise it is finished, whatever stands at the folder's place by now. */
async function settleCutDeletion(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<BotDeleted | null> {
  const marked = findBot(runtime, botId)
  if (!marked?.deleting) {
    return null
  }
  const { phase, chats, paused } = marked.deleting
  const bot = { ...marked, paused }
  if (phase === 'preparing' && !(await isGone(botHomeFolder(bot)))) {
    await keepBot(runtime, bot)
    return null
  }
  return finishBotDeletion(runtime, bot, chats)
}

export async function resumeBotDeletions(runtime: OrcaRuntimeService): Promise<void> {
  for (const { id } of runtime.parts.bots.records.list().filter((bot) => bot.deleting)) {
    await runKeyedSerializedOperation(deletes, id, () => settleCutDeletion(runtime, id)).catch(
      (error: unknown) => console.warn('[bots] could not finish a cut delete', error)
    )
  }
  void cleanUpCopies(runtime)
}
