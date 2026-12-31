// Post-delete cleanup for orchestration rows and orphaned child worker processes of a deleted bot.
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../../../shared/bot-types'
import { forEachWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import type { BotDeleteParams } from '../../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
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
import type { BotDeleted, BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import {
  type BotDeletionMark,
  readBotDeletionMarks,
  saveBotDeletionMark
} from '../../../../../bots/core/bot-deletion-marks'
import { readBotToolServers } from '../../../../../bots/tools/bot-tools-file'
import {
  eraseTakenFolder,
  isGone,
  planBotFolder,
  takeBotFolderAway
} from '../../../../../bots/workspaces/bot-home-removal'
import {
  canDeleteAgentCopies,
  deleteAgentCopies
} from '../../../../../native-chat/chat-deletion/agent-chat-copies'
import {
  agentsOfChats,
  deleteBotChats,
  stopBotChats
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

/** Handles `bots.delete`: refuses unsaved drafts, deletes the bot, releases links, and prunes state. */
export async function deleteBotHandler(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService
): Promise<BotDeleted> {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
  if (bot) {
    refuseUnsavedFolderDrafts(runtime.parts.host.requireStore(), bot.folderWorkspaceId)
  }
  return bot && params.everything ? deleteWholeBot(runtime, bot) : deleteBotRecord(params, runtime)
}

async function deleteBotRecord(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService,
  /** Its tools as read before its folder went. */
  tools?: readonly BotToolServer[]
): Promise<BotDeleted> {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === params.botId)
  const sessionIds = bot ? collectBotSessionIds(bot) : []
  if (bot) {
    await composioBotsOf(runtime).willDelete(bot.id)
    await forgetDeletedBotTools(runtime, bot, tools)
  }
  const deleted = await runtime.parts.bots.records.delete(params)
  const cleanup = googleSetupRuns()
    .forget(params.botId)
    .catch((error) => {
      console.warn('[bots] could not clear deleted bot Google setup', error)
    })
  if (bot) {
    releaseDeletedBotLinks(runtime, bot)
    await composioBotsOf(runtime).forget(bot.id)
  }
  await dropUnreadBotRequests(runtime, params.botId, 'deleted')
  await cleanupDeletedBotOrchestration(runtime, params.botId, sessionIds)
  await Promise.all([cleanup, composioSetupHomes().forget(params.botId)])
  return deleted
}

/** What deleting `botId` with everything will do, for the question the person is asked. */
export async function readBotDeletePlan(
  runtime: OrcaRuntimeService,
  botId: string
): Promise<BotDeletePlan> {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const agents = await agentsOfChats(runtime, collectBotSessionIds(bot))
  return {
    people: (bot.shares ?? []).filter((share) => share.kind === 'account' && botShareUsable(share))
      .length,
    folder: await planBotFolder(runtime, bot),
    agentsKeepingCopies: agents.filter((agent) => !canDeleteAgentCopies(agent))
  }
}

/** The folder goes first, in one step: until then a cut or refusal leaves the bot whole, and after it
 *  the saved mark has the next start finish. The bot's entry goes last, so its chats stay findable. */
async function deleteWholeBot(runtime: OrcaRuntimeService, bot: Bot): Promise<BotDeleted> {
  const { records } = runtime.parts.bots
  const folder = await planBotFolder(runtime, bot)
  const takesFolder = folder.result !== 'stays' && folder.result !== 'gone'
  const tools = await readBotToolServers(folder.path).catch(() => [])
  const mark: BotDeletionMark = {
    folderPending: takesFolder,
    wasPaused: bot.paused,
    folderPath: folder.path,
    conversations: []
  }
  await saveBotDeletionMark(bot.id, mark)
  try {
    // Paused, no automation, mail or connector starts a turn in a folder on its way out.
    await records.update(bot.id, { paused: true })
    mark.conversations = await stopBotChats(runtime, collectBotSessionIds(bot))
    await saveBotDeletionMark(bot.id, mark)
    if (takesFolder) {
      await takeBotFolderAway(runtime, bot.id, folder)
    }
  } catch (error) {
    await keepBot(runtime, bot.id, mark)
    throw error
  }
  const copiesLeft = await finishBotDeletion(runtime, bot, mark, tools)
  return { deleted: true, folder, copiesLeft }
}

async function keepBot(
  runtime: OrcaRuntimeService,
  botId: string,
  { wasPaused }: BotDeletionMark
): Promise<void> {
  await runtime.parts.bots.records.update(botId, { paused: wasPaused })
  await saveBotDeletionMark(botId, null)
}

async function finishBotDeletion(
  runtime: OrcaRuntimeService,
  bot: Bot,
  mark: BotDeletionMark,
  tools: readonly BotToolServer[] = []
): Promise<string[]> {
  const sessionIds = collectBotSessionIds(bot)
  // A room closes the member's chat as it leaves, so while that chat is still there.
  await leaveBotGroups({ host: { service: runtime } }, bot.id)
  await deleteBotChats(runtime, sessionIds)
  const copiesLeft = await deleteAgentCopies(runtime, mark.folderPath, mark.conversations)
  await eraseTakenFolder(bot.id)
  await deleteBotRecord({ botId: bot.id }, runtime, tools)
  await saveBotDeletionMark(bot.id, null)
  return copiesLeft
}

/** At start: a delete that was cut before the folder went is undone, a later one finished. */
export async function resumeBotDeletions(runtime: OrcaRuntimeService): Promise<void> {
  const marks = await readBotDeletionMarks()
  for (const bot of runtime.parts.bots.records.list()) {
    const mark = marks[bot.id]
    if (mark) {
      const whole = mark.folderPending && !(await isGone(mark.folderPath))
      await (whole ? keepBot(runtime, bot.id, mark) : finishBotDeletion(runtime, bot, mark)).catch(
        (error: unknown) => console.warn('[bots] could not finish a cut delete', error)
      )
    }
  }
}
