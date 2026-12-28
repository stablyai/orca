import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import {
  activateAiVaultStructuredSession,
  structuredSessionOpenFeedback
} from './agent-session/open/activate-ai-vault-structured-session'
import { openOrchestrationDispatch } from './agent-session/open/open-agent-message-sender'
import {
  focusTerminal,
  showLookupFailure,
  type LookupFailure
} from './agent-session/open/open-located-agent-message-sender'
import { provesTerminalGone } from '@/lib/terminal/handles/focus-terminal-handle'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import type { OrchestrationPartyLocationResult } from '#shared/orchestration/orchestration-caller-status'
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
  toRuntimeExecutionHostId,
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
  /** Stable checkout identity recorded for the attempt; path-derived worktreeId alone is ambiguous. */
  worktreeInstanceId?: string | null
  /** Original execution host relative to the bot host; sent to verify no host drift. */
  expectedHostId?: ExecutionHostId | null
  openPreview?: (request: BotWorkerArchiveModalRequest) => void
}

type CheckoutIdentityVerdict = 'exact' | 'gone' | 'replaced' | 'ambiguous'

function checkoutIdentityVerdict(
  workspaceId: string | null,
  recordedInstanceId: string | null | undefined
): CheckoutIdentityVerdict {
  if (!workspaceId) {
    return 'gone'
  }
  const state = useAppStore.getState()
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state) ?? {}, workspaceId)
  if (worktree) {
    if (!recordedInstanceId) {
      return 'ambiguous'
    }
    return worktree.instanceId === recordedInstanceId ? 'exact' : 'replaced'
  }
  const folder = (selectFolderWorkspaces(state) ?? []).find(
    (workspace) => folderWorkspaceKey(workspace.id) === workspaceId
  )
  if (folder) {
    return 'ambiguous'
  }
  return 'gone'
}

function openWorkerArchivePreview(
  worker: OpenableWorker,
  target: RuntimeClientTarget,
  archivedPreview: BotWorkerArchivedPreviewContext,
  inferredExpectedHostId?: ExecutionHostId | null
): boolean {
  const open = archivedPreview.openPreview ?? openBotWorkerArchiveModal
  const expectedHostId = archivedPreview.expectedHostId ?? inferredExpectedHostId ?? null
  open({
    botId: archivedPreview.botId,
    hostId:
      target.kind === 'environment'
        ? (`runtime:${target.environmentId}` as const)
        : LOCAL_EXECUTION_HOST_ID,
    dispatchId: worker.dispatchId,
    title: worker.title,
    branch: archivedPreview.branch ?? null,
    worktreeId: worker.worktreeId ?? null,
    ...(expectedHostId ? { expectedHostId } : {})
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
    ? (inferredHostId?: ExecutionHostId | null) =>
        openWorkerArchivePreview(worker, target, archivedPreview, inferredHostId)
    : undefined
  if (openPreview && archivedPreview) {
    const verdict = checkoutIdentityVerdict(worker.worktreeId, archivedPreview.worktreeInstanceId)
    if (
      worker.host !== 'remote' &&
      worker.chatSessionId &&
      worker.worktreeId &&
      verdict === 'exact'
    ) {
      const feedback = {
        ...structuredSessionOpenFeedback,
        workspaceMissing: () => openPreview(),
        terminalGone: () => openPreview(),
        gone: () => openPreview()
      }
      return activateAiVaultStructuredSession(
        { structuredSession: { workspaceId: worker.worktreeId, sessionId: worker.chatSessionId } },
        {
          ...(signal ? { deps: sessionOpenDeps(signal) } : {}),
          retry: () => openOrchestrationWorker(worker, target, undefined, archivedPreview),
          feedback
        },
        target
      )
    }
    // Resolve original dispatch identity read-only before any mutating partyOpen/resume call.
    let located: OrchestrationPartyLocationResult
    try {
      located = await callRuntimeRpc(
        target,
        'orchestration.partyLocation',
        { address: `dispatch:${worker.dispatchId}` },
        { timeoutMs: 5_000 }
      )
    } catch (error) {
      if (signal?.aborted) {
        return false
      }
      if (provesTerminalGone(error)) {
        return openPreview()
      }
      showLookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable', worker.title)
      return false
    }
    if (signal?.aborted) {
      return false
    }
    const inferredHostId = located.pairedServer
      ? toRuntimeExecutionHostId(located.pairedServer)
      : target.kind === 'local'
        ? LOCAL_EXECUTION_HOST_ID
        : null
    if (located.location?.kind === 'terminal') {
      const envId =
        located.location.environmentId ??
        (target.kind === 'environment' ? target.environmentId : null)
      return focusTerminal(
        located.location.handle,
        envId,
        {
          gone: () => openPreview(inferredHostId),
          lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, worker.title)
        },
        signal
      )
    }
    if (located.location?.kind === 'chat') {
      if (verdict === 'replaced') {
        return openPreview(inferredHostId)
      }
      return activateAiVaultStructuredSession(
        {
          structuredSession: {
            workspaceId: located.location.worktreeId,
            sessionId: located.location.sessionId
          }
        },
        {
          ...(signal ? { deps: sessionOpenDeps(signal) } : {}),
          retry: () => openOrchestrationWorker(worker, target, undefined, archivedPreview),
          feedback: {
            ...structuredSessionOpenFeedback,
            workspaceMissing: () => openPreview(inferredHostId),
            terminalGone: () => openPreview(inferredHostId),
            gone: () => openPreview(inferredHostId)
          }
        },
        target
      )
    }
    // Fail safe to read-only archive preview whenever checkout identity is missing, replaced, or ambiguous.
    if (
      verdict !== 'exact' ||
      Boolean(located.pairedServer) ||
      located.lost !== 'terminal' ||
      target.kind !== 'local'
    ) {
      return openPreview(inferredHostId)
    }
    let fallback: Promise<boolean> | undefined
    const triggerPreview = (): void => {
      fallback ??= Promise.resolve(openPreview(inferredHostId))
    }
    const terminalGone = (): void => {
      fallback ??= openWorkerTranscript(
        worker.dispatchId,
        target,
        () => revealWorkspaceOfGoneTerminal(worker, target),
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
          workspaceMissing: triggerPreview,
          gone: triggerPreview,
          notLocated: triggerPreview
        },
        terminal: {
          gone: terminalGone,
          lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, worker.title)
        }
      },
      undefined,
      signal
    )
    return fallback ?? opened
  }
  if (worker.host !== 'remote' && worker.chatSessionId && worker.worktreeId) {
    return activateAiVaultStructuredSession(
      { structuredSession: { workspaceId: worker.worktreeId, sessionId: worker.chatSessionId } },
      signal
        ? { deps: sessionOpenDeps(signal), retry: () => openOrchestrationWorker(worker, target) }
        : undefined,
      target
    )
  }
  // The host finds the terminal gone at lookup (no pane for its handle), or focus finds it gone.
  let fallback: Promise<boolean> | undefined
  const terminalGone = (): void => {
    fallback ??= openWorkerTranscript(
      worker.dispatchId,
      target,
      () => revealWorkspaceOfGoneTerminal(worker, target),
      signal
    )
  }
  const opened = await openOrchestrationDispatch(
    `dispatch:${worker.dispatchId}`,
    worker.title,
    target,
    {
      open: { ...structuredSessionOpenFeedback, terminalGone },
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
