// Post-delete cleanup for orchestration rows and orphaned child worker processes of a deleted bot.
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../../../shared/bot-types'
import type { BotDeleteParams } from '../../../../shared/rpc-contract/bots-params'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { composioSetupHomes } from '../../../composio/composio-setup-homes'
import { googleSetupRuns } from '../../../google/google-setup-runs'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { refuseUnsavedFolderDrafts } from '../../repositories/folder-workspace-deletion'
import { composioBotsOf } from './bots-composio'
import { releaseDeletedBotLinks } from './bots-home-release'
import { forgetDeletedBotTools } from './bots-tools'
import { dropUnreadBotRequests } from './orchestration/messaging/bot-request-outcome'
import { stopWorkerAndHelpers } from './orchestration/worker/worker-stop'

/** Collects every known session id (and /clear root) belonging to `bot` before its home is removed. */
export function collectBotSessionIds(
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>
): string[] {
  const ids = new Set<string>()
  const records = readAgentSessionRecordStore()
  const resolveRoot = records ? createCanonicalOrcaSessionResolver(records) : null
  const add = (sessionId: string | null | undefined): void => {
    if (!sessionId) {
      return
    }
    ids.add(sessionId)
    if (resolveRoot && isOrcaSessionId(sessionId)) {
      ids.add(resolveRoot(sessionId))
    }
  }
  add(bot.chatSessionId)
  for (const share of bot.shares ?? []) {
    if (share.kind === 'account') {
      add(share.homeSessionId)
    }
  }
  if (records) {
    const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
    for (const record of records.listRecords()) {
      if (record.location.workspaceId === homeKey) {
        add(record.sessionId)
      }
    }
  }
  return [...ids]
}

/** Prunes deleted-bot orchestration rows and stops orphaned local worker dispatches without deleting worktrees. */
export async function cleanupDeletedBotOrchestration(
  runtime: OrcaRuntimeService,
  botId: string,
  sessionIds: readonly string[]
): Promise<void> {
  const db = runtime.getExistingOrchestrationDb?.() ?? runtime.getOrchestrationDb()
  try {
    db.deleteBotConversationActsFor({
      sessionIds,
      listHolderPrefix: teammateTabListKey({ botId, accountId: '' })
    })
    db.pruneSettledBotRequests(botId)
  } catch (error) {
    console.warn('[bots] could not prune orchestration rows for deleted bot', error)
  }

  if (sessionIds.length === 0) {
    return
  }
  const active = db.listDispatchesCreatedByAny({ orcaSessionIds: sessionIds, paneKeys: [] }, 0)
  if (active.length === 0) {
    return
  }
  const localStops: Promise<unknown>[] = []
  for (const { id: dispatchId } of active) {
    if (db.getFederatedDispatch(dispatchId)) {
      // Best-effort remote stop so an unreachable server never stalls bot deletion.
      void stopWorkerAndHelpers(runtime, dispatchId, {
        callerFingerprint: 'host:bot-delete',
        requestId: `bot-delete:${botId}:${dispatchId}`,
        method: 'bots.delete',
        payloadHash: botId
      }).catch(() => undefined)
    } else {
      localStops.push(stopWorkerAndHelpers(runtime, dispatchId, undefined).catch(() => undefined))
    }
  }
  await Promise.allSettled(localStops)
}

/** Handles `bots.delete`: refuses unsaved drafts, deletes the bot, releases links, and prunes state. */
export async function deleteBotHandler(
  params: BotDeleteParams,
  runtime: OrcaRuntimeService
): Promise<{ deleted: boolean }> {
  const bot = runtime.bots.list().find((entry) => entry.id === params.botId)
  const sessionIds = bot ? collectBotSessionIds(bot) : []
  if (bot) {
    // Before anything goes: its home's purge would drop unsaved editor text, as on the desktop.
    refuseUnsavedFolderDrafts(runtime.requireStore(), bot.folderWorkspaceId)
    // Listed first so a crash mid-delete still cleans up; nothing goes while the bot is here.
    await composioBotsOf(runtime).willDelete(bot.id)
    await forgetDeletedBotTools(runtime, bot)
  }
  const deleted = await runtime.bots.delete(params)
  if (bot) {
    releaseDeletedBotLinks(runtime, bot)
    await composioBotsOf(runtime).forget(bot.id)
  }
  await dropUnreadBotRequests(runtime, params.botId, 'deleted')
  await cleanupDeletedBotOrchestration(runtime, params.botId, sessionIds)
  googleSetupRuns().forget(params.botId)
  await composioSetupHomes().forget(params.botId)
  return deleted
}
