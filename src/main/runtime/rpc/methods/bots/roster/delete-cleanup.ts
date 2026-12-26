// Post-delete cleanup for orchestration rows and orphaned child worker processes of a deleted bot.
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../../../shared/bot-types'
import { forEachWithConcurrency } from '../../../../../../shared/concurrency/map-with-concurrency'
import type {
  BotDeleteParams,
  BotDeleteResult
} from '../../../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { teammateTabListKey } from '../../../../../bots/team-share/teammate-rules'
import { composioSetupHomes } from '../../../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../../../google/google-setup-runs'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { workspaceConversationKeys } from '../../../../agent-session/records/agent-session-conversation-key-index'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { refuseUnsavedFolderDrafts } from '../../../../repositories/folder-workspace-deletion'
import { composioBotsOf } from '../composio/bots-composio'
import { releaseDeletedBotLinks } from './home-release'
import { forgetDeletedBotTools } from '../tools/bots-tools'
import { dropUnreadBotRequests } from '../../orchestration/messaging/bot-request-outcome'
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
export function collectBotSessionIds(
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
    const db = runtime.getExistingOrchestrationDb
      ? runtime.getExistingOrchestrationDb()
      : runtime.getOrchestrationDb()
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

/** Handles `bots.delete`: refuses unsaved drafts, deletes the bot, releases links, and prunes state. */
export async function deleteBotHandler(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService
): Promise<BotDeleteResult> {
  const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
  const sessionIds = bot ? collectBotSessionIds(bot) : []
  if (bot) {
    refuseUnsavedFolderDrafts(runtime.requireStore(), bot.folderWorkspaceId)
    await composioBotsOf(runtime).willDelete(bot.id)
    await forgetDeletedBotTools(runtime, bot)
  }
  const deleted = await runtime.bots.delete(params)
  const cleanup = cleanUpAfterDelete('Google setup', () => googleSetupRuns().forget(params.botId))
  if (bot) {
    await cleanUpAfterDelete('workspace links', () => releaseDeletedBotLinks(runtime, bot))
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
