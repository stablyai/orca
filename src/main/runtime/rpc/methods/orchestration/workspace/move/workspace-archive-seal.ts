import { errorMessage } from '#shared/errors/error-message'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import {
  WorkspaceArchiveSealParams,
  WorkspaceArchiveSettleParams,
  WorkspaceMoveDescribeParams
} from '#shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import {
  fenceSessionArchiveDispatch,
  getSessionArchiveDispatch,
  recordSessionArchiveDispatch
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { archiveWorkerTurn } from '../../../../../orchestration/workers/session-archive/session-archive-writer'
import { agentHistoryRoots } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'
import {
  captureWorktree,
  defaultBaseRef,
  gitOrNull
} from '../../../../../orchestration/workers/session-archive/session-archive-git'
import type { SessionArchiveManifest } from '../../../../../orchestration/workers/session-archive/session-archive-manifest'
import { markImportedTurn } from '../../../../../orchestration/workers/session-archive/session-archive-owner'
import { archiveFolderTurn } from '../../../../../orchestration/workers/session-archive/workspace-folder-archive'
import {
  dispatchArchiveDir,
  openSessionArchiveRoot,
  readLatestTurn
} from '../../../../../orchestration/workers/session-archive/session-archive-store'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import {
  peerOwnerOf,
  requireFreshChatMove,
  requireOwnSealedChatMove,
  requirePeerMayMoveChat
} from '../../chat/move/chat-move-peer-access'
import { describeWorkspaceHere } from './workspace-move-source'

type SealParams = z.infer<typeof WorkspaceArchiveSealParams>
type SettleParams = z.infer<typeof WorkspaceArchiveSettleParams>

export type WorkspaceSealReceipt = { turn: number; sealed: true; closedTerminals: number }
export type WorkspaceSettleReceipt = { removed: boolean; warning: string | null }

export const ORCHESTRATION_WORKSPACE_SOURCE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workspaceMoveDescribe',
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceMoveDescribeParams,
    handler: (params, ctx) => {
      requirePeerMayMoveChat(peerOwnerOf(ctx))
      return describeWorkspaceHere(ctx.runtime, params.worktree)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workspaceArchiveSeal',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceArchiveSealParams,
    handler: async (params, ctx) => {
      const owner = requirePeerMayMoveChat(peerOwnerOf(ctx))
      await requireFreshChatMove(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        owner,
        params
      )
      return sealWorkspaceForMove(ctx.runtime, params, owner)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workspaceArchiveSettle',
    access: { kind: 'writes', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceArchiveSettleParams,
    handler: async (params, ctx) => {
      const owner = requirePeerMayMoveChat(peerOwnerOf(ctx))
      await requireOwnSealedChatMove(
        ctx.runtime.parts.orchestration.getOrchestrationDb(),
        owner,
        params
      )
      return settleWorkspaceMoveHere(ctx.runtime, params)
    }
  })
]

/**
 * The source half of a workspace move: close the terminals that run no moving chat, then pack the
 * worktree (branch, commits, staged, unstaged and untracked files) or the folder's files as one
 * archived turn under the move's ids. The workspace itself stays until the target opened it.
 */
export async function sealWorkspaceForMove(
  runtime: OrcaRuntimeService,
  params: SealParams,
  owner: string | null
): Promise<WorkspaceSealReceipt> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const recorded = getSessionArchiveDispatch(db, params.dispatchId)
  if (recorded && (recorded.state === 'superseded' || recorded.generation > params.generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Workspace move ${params.dispatchId} was already settled by a later request. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (recorded?.state === 'sealed' && recorded.turn !== null) {
    return { turn: recorded.turn, sealed: true, closedTerminals: 0 }
  }
  const place = await describeWorkspaceHere(runtime, params.worktree)
  recordSessionArchiveDispatch(
    db,
    params.dispatchId,
    params.taskId,
    params.generation,
    place.repoSelector
  )
  // Closed first, so nothing writes to the files packed below.
  for (const handle of place.terminalHandles) {
    await runtime.parts.tabClose.closeTerminal(handle).catch((error: unknown) => {
      console.warn('[workspace-move] a terminal did not close for the move', error)
    })
  }
  const userDataPath = getAppEnvironment().getPath('userData')
  const archived =
    place.kind === 'folder'
      ? await archiveFolderTurn({
          db,
          userDataPath,
          dispatchId: params.dispatchId,
          folderPath: place.path
        })
      : await archiveWorktree(runtime, params, place.path, place.repoSelector)
  if (owner) {
    await markImportedTurn(archived.dir, owner)
  }
  if (!fenceSessionArchiveDispatch(db, params.dispatchId, 'sealed', params.generation)) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Workspace move ${params.dispatchId} was settled by a later request while this one sealed it.`
    )
  }
  return {
    turn: archived.manifest.turn,
    sealed: true,
    closedTerminals: place.terminalHandles.length
  }
}

async function archiveWorktree(
  runtime: OrcaRuntimeService,
  params: SealParams,
  worktreePath: string,
  repoSelector: string | null
) {
  const archived = await archiveWorkerTurn({
    db: runtime.parts.orchestration.getOrchestrationDb(),
    userDataPath: getAppEnvironment().getPath('userData'),
    roots: agentHistoryRoots(),
    dispatchId: params.dispatchId,
    worktreePath,
    baseBranch: await defaultBaseRef(worktreePath),
    repoSelector,
    launch: { agent: 'none', model: null, effort: null, accountRef: null, agentArgs: null },
    session: null,
    unsentMail: [],
    stillAtFence: () => true
  })
  if (!archived.archived) {
    throw new OrchestrationError(
      'session_archive_failed',
      `The workspace could not be archived (${archived.error ?? archived.reason}); it stays here.`
    )
  }
  return archived
}

/**
 * The source's end of a move. Moved: the target opened the workspace, so it goes from here (a
 * worktree's branch stays; a folder's files stay on disk, as removing a folder workspace leaves
 * them). Not moved: the workspace stays as it is. Only the workspace this move sealed is removed.
 */
export async function settleWorkspaceMoveHere(
  runtime: OrcaRuntimeService,
  params: Pick<SettleParams, 'worktree' | 'taskId' | 'dispatchId' | 'moved'>
): Promise<WorkspaceSettleReceipt> {
  if (!params.moved) {
    return { removed: false, warning: null }
  }
  const root = await openSessionArchiveRoot(getAppEnvironment().getPath('userData'))
  const sealed = await readLatestTurn(dispatchArchiveDir(root, params.taskId, params.dispatchId))
  const folderId = folderIdOfSelector(params.worktree)
  const path = folderId
    ? runtime.getVisibleFolderWorkspace(folderId)?.folderPath
    : splitWorktreeIdForFilesystem(params.worktree)?.worktreePath
  const manifest = sealed?.manifest
  // Only a workspace archive (no conversation) settles here: a chat move's archive never removes a worktree.
  const workspaceArchive =
    manifest && manifest.providerSessionId === null && manifest.launch.agent === 'none'
  if (!manifest || !workspaceArchive || !path || manifest.cwd !== path) {
    return {
      removed: false,
      warning: 'The workspace here is not the one this move sealed; it stays.'
    }
  }
  const left = folderId ? null : await workLeftBehind(path, manifest)
  if (left) {
    return { removed: false, warning: `The workspace here was kept: ${left}` }
  }
  try {
    if (folderId) {
      await runtime.deleteFolderWorkspace(folderId, {})
    } else {
      const removal = await runtime.parts.workspaces.removeManagedWorktree(
        `id:${params.worktree}`,
        {
          // Forced only past what workLeftBehind proved is all carried: the uncommitted work.
          force: true,
          deleteBranch: false,
          runHooks: false,
          waitForBackgroundRemoval: true
        }
      )
      if (removal.replacementCheckoutAtPath || removal.removing === true) {
        return {
          removed: false,
          warning: removal.warning ?? 'The workspace here is still being removed.'
        }
      }
    }
    return { removed: true, warning: null }
  } catch (error) {
    const reason = errorMessage(error)
    return {
      removed: false,
      warning: `The workspace here was not removed (${reason}); remove it yourself.`
    }
  }
}

/** What removing the worktree here would lose because the move did not carry it; null when nothing. */
async function workLeftBehind(
  path: string,
  manifest: SessionArchiveManifest
): Promise<string | null> {
  const notCarried = [...manifest.repo.excluded, ...manifest.repo.uncarried]
  if (notCarried.length > 0) {
    return `${listed(notCarried)} did not move (secret-looking, too large, submodules or LFS); copy them, then remove it yourself.`
  }
  const ignored = (await gitOrNull(path, ['status', '--porcelain', '--ignored=matching']))
    ?.split('\n')
    .filter((line) => line.startsWith('!! '))
    .map((line) => line.slice(3))
  if (ignored && ignored.length > 0) {
    return `ignored files did not move (${listed(ignored)}); copy what you need, then remove it yourself.`
  }
  // A chat in a turn, an editor or a tool may have changed the files after the seal.
  const staging = await mkdtemp(join(tmpdir(), 'orca-workspace-settle-'))
  try {
    const now = await captureWorktree(path, staging, null)
    return now.head === manifest.repo.head && now.tree === manifest.repo.tree
      ? null
      : 'its files changed after the move sealed them; the changes are only here.'
  } catch {
    return 'it could not be checked against what moved.'
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

function listed(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(', ')
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown
}
