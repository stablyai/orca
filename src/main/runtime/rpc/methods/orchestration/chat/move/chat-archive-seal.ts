import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { ChatArchiveSealParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-chat-move-params'
import { getAppEnvironment } from '../../../../../../../shared/app-lifecycle/app-environment'
import { getConnectionExecutionHostId } from '../../../../../../../shared/execution-host/execution-host'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  fenceSessionArchiveDispatch,
  getSessionArchiveDispatch,
  recordSessionArchiveDispatch
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { archiveWorkerTurn } from '../../../../../orchestration/workers/session-archive/session-archive-writer'
import { agentHistoryRoots } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'
import { defaultBaseRef } from '../../../../../orchestration/workers/session-archive/session-archive-git'
import { markImportedTurn } from '../../../../../orchestration/workers/session-archive/session-archive-owner'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { getRepoIdFromWorktreeId } from '../../../../../../../shared/worktree/id'
import { describeChatSource, type DescribedChat } from './chat-move-source'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { settleChatMoveHere } from './chat-archive-settle'
import {
  movedChatOptions,
  peerOwnerOf,
  requireFreshChatMove,
  requirePeerMayMoveChat
} from './chat-move-peer-access'

type SealParams = z.infer<typeof ChatArchiveSealParams>

export type ChatSealReceipt = {
  turn: number | null
  agent: string | null
  name: string | null
  options: Record<string, string> | null
  repoSelector: string | null
  sealed: true
}

export const ORCHESTRATION_CHAT_SEAL_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatArchiveSeal',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatArchiveSealParams,
    handler: async (params, ctx) => {
      const owner = requirePeerMayMoveChat(peerOwnerOf(ctx))
      await requireFreshChatMove(ctx.runtime.getOrchestrationDb(), owner, params)
      return sealChatForMove(ctx.runtime, params, owner)
    }
  })
]

/**
 * The source half of a chat move, on the host that runs the chat: at a rest, stop it, archive its
 * worktree and transcript as one turn under the move's carrier ids, and fence that record so a
 * resent seal answers from it. The archive is marked as the caller's, so only it reads it back.
 */
export async function sealChatForMove(
  runtime: OrcaRuntimeService,
  params: SealParams,
  owner: string | null
): Promise<ChatSealReceipt> {
  const db = runtime.getOrchestrationDb()
  const recorded = getSessionArchiveDispatch(db, params.dispatchId)
  if (recorded && (recorded.state === 'superseded' || recorded.generation > params.generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Chat move ${params.dispatchId} was already settled by a later request. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (recorded?.state === 'sealed') {
    return {
      turn: recorded.turn,
      agent: null,
      name: null,
      options: null,
      repoSelector: recorded.repo_selector ?? null,
      sealed: true
    }
  }
  const chat = await describeChatSource(runtime, params.source)
  if (chat.busy && params.force !== true) {
    throw new OrchestrationError(
      'worker_busy',
      'The chat is in a turn; move it when the turn ends, or force the move to cut the turn. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const repoSelector = await chatRepoSelector(runtime, chat.worktreeId)
  recordSessionArchiveDispatch(
    db,
    params.dispatchId,
    params.taskId,
    params.generation,
    repoSelector
  )
  // Stopped first, so the transcript and tree packed below are the chat's last.
  await chat.stop(params.dispatchId)
  const archived = await archiveSealedChat(chat, params, repoSelector, db).catch(async (error) => {
    // Nothing left this host: the chat's tab comes back, closed, with its conversation intact.
    await settleChatMoveHere(runtime, params.dispatchId, false)
    throw error
  })
  if (owner) {
    await markImportedTurn(archived.dir, owner)
  }
  if (!fenceSessionArchiveDispatch(db, params.dispatchId, 'sealed', params.generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Chat move ${params.dispatchId} was settled by a later request while this one sealed it.`
    )
  }
  return {
    turn: archived.manifest.turn,
    agent: chat.agent,
    name: chat.name,
    options: movedChatOptions(chat.options) ?? null,
    repoSelector,
    sealed: true
  }
}

/** The chat's project by name, which a paired host resolves to its own clone of it. */
async function chatRepoSelector(
  runtime: OrcaRuntimeService,
  worktreeId: string
): Promise<string | null> {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  if (!repoId) {
    return null
  }
  const repo = await runtime.showRepo(`id:${repoId}`).catch(() => null)
  return repo?.displayName ? `name:${repo.displayName}` : null
}

/** The stopped chat's worktree and transcript, packed as one turn of its move. */
async function archiveSealedChat(
  chat: DescribedChat,
  params: SealParams,
  repoSelector: string | null,
  db: OrchestrationDb
) {
  const archived = await archiveWorkerTurn({
    db,
    userDataPath: getAppEnvironment().getPath('userData'),
    roots: agentHistoryRoots(),
    dispatchId: params.dispatchId,
    worktreePath: chat.worktreePath,
    baseBranch: await defaultBaseRef(chat.worktreePath),
    repoSelector,
    launch: {
      agent: chat.agent,
      model: chat.options?.model ?? null,
      effort: chat.options?.effort ?? null,
      accountRef: null,
      agentArgs: null
    },
    session: {
      agent: chat.agent,
      providerSession: chat.providerSession,
      captureHostId: getConnectionExecutionHostId(null)
    },
    unsentMail: [],
    stillAtFence: () => true
  })
  if (!archived.archived) {
    throw new OrchestrationError(
      'session_archive_failed',
      `The chat's conversation could not be archived (${archived.error ?? archived.reason}); the chat stays here.`
    )
  }
  return archived
}
