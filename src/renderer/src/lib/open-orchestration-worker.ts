import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from './agent-session/open/activate-ai-vault-structured-session'
import { openOrchestrationDispatch } from './agent-session/open/open-agent-message-sender'
import {
  showLookupFailure,
  type LookupFailure
} from './agent-session/open/open-located-agent-message-sender'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { showAgentPaneUnavailable } from '@/lib/agent-status/presentation/stale-agent-row'
import { openAiVaultSessionLogInOrca } from '@/lib/agent-session/history/ai-vault-session-log-open'
import { canOpenAiVaultSessionLogInOrca } from '@/lib/agent-session/history/ai-vault-session-path-actions'
import {
  isAiVaultAgent,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  ORCHESTRATION_WORKER_TRANSCRIPT_METHOD,
  type OrchestrationWorkerTranscriptResult
} from '../../../shared/orchestration/workers/orchestration-worker-transcript'
import { revealAgentPane } from './workspace/activation/reveal-agent-pane'
import { activateAndRevealWorkspaceWithOutcome } from './workspace/activation/worktree-activation'
import {
  isWorkspaceOwnedByThisWindow,
  workspaceRefForRenderer
} from './workspace/ownership/window-ownership-client'
import { getKnownExecutionHostIdForWorktree } from './workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  openBotWorkerArchiveModal,
  type BotWorkerArchiveModalRequest
} from '@/lib/bot-worker-archive-modal'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { RuntimeClientTarget } from '../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'

export type BotWorkerArchivedPreviewContext = {
  botId: string
  branch?: string | null
  openPreview?: (request: BotWorkerArchiveModalRequest) => void
}

function workerWorkspaceExists(workspaceId: string | null): boolean {
  if (!workspaceId) {
    return false
  }
  const state = useAppStore.getState()
  if (findFirstIndexedWorktree(selectWorktreesByRepo(state) ?? {}, workspaceId)) {
    return true
  }
  return (selectFolderWorkspaces(state) ?? []).some(
    (workspace) => folderWorkspaceKey(workspace.id) === workspaceId
  )
}

function openWorkerArchivePreview(
  worker: OpenableWorker,
  target: RuntimeClientTarget,
  archivedPreview: BotWorkerArchivedPreviewContext
): boolean {
  const open = archivedPreview.openPreview ?? openBotWorkerArchiveModal
  open({
    botId: archivedPreview.botId,
    hostId:
      target.kind === 'environment'
        ? (`runtime:${target.environmentId}` as const)
        : LOCAL_EXECUTION_HOST_ID,
    dispatchId: worker.dispatchId,
    title: worker.title,
    branch: archivedPreview.branch ?? null,
    worktreeId: worker.worktreeId ?? null
  })
  return true
}

/** Opens a worker's workspace on its own pane; `hostId` names a paired computer's workspace. */
export function revealWorkerPane(
  workspaceId: string,
  paneKey: string | null,
  hostId?: `runtime:${string}`
): boolean | Promise<boolean> {
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (pane) {
    return revealAgentPane({
      worktreeId: workspaceId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      executionHostId: hostId ?? null
    })
  }
  return revealWorkerWorkspace(workspaceId, hostId, false)
}

function revealWorkerWorkspace(
  workspaceId: string,
  hostId: ExecutionHostId | undefined,
  notify: boolean
): boolean | Promise<boolean> {
  const owner = hostId ?? getKnownExecutionHostIdForWorktree(useAppStore.getState(), workspaceId)
  if (!isWorkspaceOwnedByThisWindow(workspaceId, owner)) {
    const ref = workspaceRefForRenderer(workspaceId, owner)
    return (
      window.api.ownership?.select(ref, { focus: true }).then(
        (result) => result.ok,
        () => false
      ) ?? false
    )
  }
  const outcome = activateAndRevealWorkspaceWithOutcome(workspaceId, { executionHostId: hostId })
  if ('opened' in outcome) {
    return true
  }
  if (notify && !outcome.refused.failureNotified) {
    showAgentPaneUnavailable()
  }
  return false
}

type OpenableWorker = Pick<
  OrchestrationSessionWorker,
  'dispatchId' | 'title' | 'worktreeId' | 'chatSessionId'
> &
  Partial<Pick<OrchestrationSessionWorker, 'host' | 'hostEnvironmentId'>>

/** A worker whose terminal is gone and has no log to show opens its workspace, where its work is. Only a workspace its
 *  record places on the host that answered: a federated worker's is on another computer, and a row without a record
 *  gets the notice. */
function revealWorkspaceOfGoneTerminal(
  worker: OpenableWorker,
  target: RuntimeClientTarget
): boolean | Promise<boolean> {
  if (worker.host !== 'local' || !worker.worktreeId) {
    showAgentPaneUnavailable()
    return false
  }
  const hostId =
    target.kind === 'environment'
      ? (`runtime:${target.environmentId}` as const)
      : LOCAL_EXECUTION_HOST_ID
  return revealWorkerWorkspace(worker.worktreeId, hostId, true)
}

/** Opens the worker's chat tab, else the worker through its Dispatch, so a terminal Orca closed reopens;
 *  a terminal that is gone for good (its workspace removed, say) shows the conversation's log instead,
 *  and with no log to show, the worker's workspace. */
export async function openOrchestrationWorker(
  worker: OpenableWorker,
  target: RuntimeClientTarget,
  signal?: AbortSignal,
  archivedPreview?: BotWorkerArchivedPreviewContext
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  const openPreview = archivedPreview
    ? () => openWorkerArchivePreview(worker, target, archivedPreview)
    : undefined
  if (worker.host !== 'remote' && worker.chatSessionId && worker.worktreeId) {
    const feedback = openPreview
      ? {
          ...structuredSessionOpenFeedback,
          workspaceMissing: openPreview,
          terminalGone: () => {
            if (!workerWorkspaceExists(worker.worktreeId)) {
              openPreview()
            } else {
              showAgentPaneUnavailable()
            }
          },
          gone: (agent?: string) => {
            if (!workerWorkspaceExists(worker.worktreeId)) {
              openPreview()
            } else {
              structuredSessionOpenFeedback.gone(agent)
            }
          }
        }
      : undefined
    return activateAiVaultStructuredSession(
      { structuredSession: { workspaceId: worker.worktreeId, sessionId: worker.chatSessionId } },
      signal || feedback
        ? {
            ...(signal
              ? {
                  deps: sessionOpenDeps(signal),
                  retry: () => openOrchestrationWorker(worker, target, undefined, archivedPreview)
                }
              : {
                  retry: () => openOrchestrationWorker(worker, target, undefined, archivedPreview)
                }),
            ...(feedback ? { feedback } : {})
          }
        : undefined,
      target
    )
  }
  // The host finds the terminal gone at lookup (no pane for its handle), or focus finds it gone.
  let fallback: Promise<boolean> | undefined
  const triggerPreview = (): void => {
    if (openPreview) {
      fallback ??= Promise.resolve(openPreview())
    }
  }
  const terminalGone = (): void => {
    if (openPreview) {
      if (target.kind === 'local' && !workerWorkspaceExists(worker.worktreeId)) {
        triggerPreview()
        return
      }
      if (target.kind === 'environment') {
        fallback ??= Promise.resolve(
          worker.host === 'local' && worker.worktreeId
            ? revealWorkerWorkspace(
                worker.worktreeId,
                `runtime:${target.environmentId}` as const,
                false
              )
            : false
        ).then((opened) => (opened ? true : openPreview()))
        return
      }
      if (worker.host === 'remote') {
        triggerPreview()
        return
      }
    }
    fallback ??= openWorkerTranscript(
      worker.dispatchId,
      target,
      () =>
        openPreview && !workerWorkspaceExists(worker.worktreeId)
          ? openPreview()
          : revealWorkspaceOfGoneTerminal(worker, target),
      signal
    )
  }
  const opened = await openOrchestrationDispatch(
    `dispatch:${worker.dispatchId}`,
    worker.title,
    target,
    {
      open: {
        ...structuredSessionOpenFeedback,
        terminalGone,
        ...(openPreview
          ? {
              workspaceMissing: triggerPreview,
              gone: (agent?: string) => {
                if (!workerWorkspaceExists(worker.worktreeId)) {
                  triggerPreview()
                } else {
                  structuredSessionOpenFeedback.gone(agent)
                }
              }
            }
          : {})
      },
      terminal: {
        gone: terminalGone,
        lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, worker.title)
      }
    },
    worker.host === 'remote' ? worker.hostEnvironmentId : undefined,
    signal
  )
  return fallback ?? opened
}

/** The worker's conversation log, read only; `noLog` when there is none to show (the dead-pane notice by default). */
export async function openWorkerTranscript(
  dispatchId: string,
  target: RuntimeClientTarget,
  noLog: () => boolean | void | Promise<boolean> = showAgentPaneUnavailable,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  // The host answers with its own paths, which only this computer's host shares with us.
  if (target.kind === 'local') {
    let result: OrchestrationWorkerTranscriptResult | null = null
    try {
      result = await callRuntimeRpc<OrchestrationWorkerTranscriptResult>(
        target,
        ORCHESTRATION_WORKER_TRANSCRIPT_METHOD,
        { dispatch: dispatchId }
      )
    } catch {
      // An older host has no transcript method; it falls through to noLog.
    }
    if (signal?.aborted) {
      return false
    }
    const transcript = result?.transcript
    const log: Pick<AiVaultSession, 'agent' | 'filePath' | 'executionHostId'> | null =
      transcript && isAiVaultAgent(transcript.agent)
        ? {
            agent: transcript.agent,
            filePath: transcript.path,
            executionHostId: LOCAL_EXECUTION_HOST_ID
          }
        : null
    if (
      log &&
      canOpenAiVaultSessionLogInOrca(log) &&
      (await openAiVaultSessionLogInOrca(log, { notifyMissingWorkspace: false }))
    ) {
      return true
    }
  }
  return !signal?.aborted && (await noLog()) === true
}
