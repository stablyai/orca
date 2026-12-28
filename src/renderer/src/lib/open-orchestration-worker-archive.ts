import { sessionOpenDeps } from '@/lib/agent-session/open/session-open-deps'
import { defaultDeps } from '@/lib/agent-session/open/open-existing-structured-session'
import { revealStructuredSession } from '@/lib/agent-session/open/structured-session-restore'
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
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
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
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

export type BotWorkerArchivedPreviewContext = {
  botId: string
  branch?: string | null
  /** Stable checkout identity recorded for the attempt; path-derived worktreeId alone is ambiguous. */
  worktreeInstanceId?: string | null
  /** Attempt start time (ms) for legacy checkout identity comparison when instanceId is absent. */
  startedAt?: number | null
  /** True when the row still represents an active worker. */
  isLive?: boolean
  /** Original execution host relative to the bot host; sent to verify no host drift. */
  expectedHostId?: ExecutionHostId | null
  openPreview?: (request: BotWorkerArchiveModalRequest) => void
}

type OpenableWorker = Pick<
  OrchestrationSessionWorker,
  'dispatchId' | 'title' | 'worktreeId' | 'chatSessionId'
> &
  Partial<Pick<OrchestrationSessionWorker, 'host' | 'hostEnvironmentId'>>

type CheckoutIdentityVerdict = 'exact' | 'gone' | 'replaced' | 'ambiguous'

function checkoutIdentityVerdict(
  workspaceId: string | null,
  recordedInstanceId: string | null | undefined,
  workerStartedAt?: number | null
): CheckoutIdentityVerdict {
  if (!workspaceId) {
    return 'gone'
  }
  const state = useAppStore.getState()
  const worktree = findFirstIndexedWorktree(selectWorktreesByRepo(state) ?? {}, workspaceId)
  if (worktree) {
    if (recordedInstanceId) {
      return worktree.instanceId === recordedInstanceId ? 'exact' : 'replaced'
    }
    if (
      typeof worktree.createdAt === 'number' &&
      Number.isFinite(worktree.createdAt) &&
      typeof workerStartedAt === 'number' &&
      Number.isFinite(workerStartedAt) &&
      workerStartedAt > 0
    ) {
      return worktree.createdAt > workerStartedAt ? 'replaced' : 'exact'
    }
    return 'ambiguous'
  }
  const folder = (selectFolderWorkspaces(state) ?? []).find(
    (workspace) => folderWorkspaceKey(workspace.id) === workspaceId
  )
  return folder ? 'ambiguous' : 'gone'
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

function openStructuredChatWithFallback(args: {
  workspaceId: string
  sessionId: string
  openTarget: RuntimeClientTarget
  retry: () => Promise<boolean>
  fallback: () => boolean
  expectedWorktreeInstanceId?: string | null
  signal?: AbortSignal
}): Promise<boolean> {
  const feedback = {
    ...structuredSessionOpenFeedback,
    workspaceMissing: args.fallback,
    terminalGone: args.fallback,
    gone: args.fallback
  }
  const expectedInstanceId = args.expectedWorktreeInstanceId ?? undefined
  const baseDeps = args.signal ? { ...defaultDeps, ...sessionOpenDeps(args.signal) } : defaultDeps
  const deps =
    expectedInstanceId && args.openTarget.kind === 'local'
      ? {
          ...baseDeps,
          ...feedback,
          reveal: (target: {
            worktreeId: string
            sessionId: string
            target?: RuntimeClientTarget
          }) =>
            revealStructuredSession({
              ...target,
              expectedWorktreeInstanceId: expectedInstanceId
            })
        }
      : args.signal
        ? { ...baseDeps, ...feedback }
        : undefined
  return activateAiVaultStructuredSession(
    { structuredSession: { workspaceId: args.workspaceId, sessionId: args.sessionId } },
    {
      ...(deps ? { deps } : {}),
      retry: args.retry,
      feedback
    },
    args.openTarget
  )
}

function resolveLocalChatVerdict(args: {
  worktreeId: string
  hostVerdict: OrchestrationPartyLocationResult['checkoutIdentity']
  archivedPreview: BotWorkerArchivedPreviewContext
}): CheckoutIdentityVerdict {
  if (args.hostVerdict) {
    return args.hostVerdict
  }
  if (args.archivedPreview.isLive) {
    // Only an explicit durable instanceId mismatch may block a live chat when no host verdict exists.
    return args.archivedPreview.worktreeInstanceId
      ? checkoutIdentityVerdict(args.worktreeId, args.archivedPreview.worktreeInstanceId)
      : 'ambiguous'
  }
  return checkoutIdentityVerdict(
    args.worktreeId,
    args.archivedPreview.worktreeInstanceId,
    args.archivedPreview.startedAt
  )
}

async function resolvePinnedRedirectTarget(args: {
  originTarget: RuntimeClientTarget
  pairedEnvId: string
  pairedServerFingerprint: string | undefined
}): Promise<RuntimeClientTarget | null> {
  // Missing fingerprint must never redirect to or focus an unpinned target.
  if (!args.pairedServerFingerprint) {
    return null
  }
  const originEnvId =
    args.originTarget.kind === 'environment' ? args.originTarget.environmentId : null
  if (originEnvId !== null) {
    try {
      const localStatus = await callRuntimeRpc<{ peerFingerprint?: string }>(
        { kind: 'local' },
        'status.get',
        undefined,
        { timeoutMs: 5_000 }
      )
      if (localStatus?.peerFingerprint === args.pairedServerFingerprint) {
        return { kind: 'local' }
      }
    } catch {
      // Continue to check paired environments if local status cannot be read.
    }
  }
  const environments = useAppStore.getState().runtimeEnvironments ?? []
  const matched =
    originEnvId === null
      ? environments.find(
          (candidate) =>
            candidate.id === args.pairedEnvId &&
            candidate.peerFingerprint === args.pairedServerFingerprint
        )
      : environments.find(
          (candidate) =>
            candidate.id !== originEnvId &&
            candidate.peerFingerprint === args.pairedServerFingerprint
        )
  return matched ? { kind: 'environment', environmentId: matched.id } : null
}

async function focusLocatedTerminal(args: {
  location: { handle: string; environmentId?: string; peerFingerprint?: string }
  originTarget: RuntimeClientTarget
  title: string
  inferredHostId: ExecutionHostId | null
  openPreview: (inferredHostId?: ExecutionHostId | null) => boolean
  signal?: AbortSignal
}): Promise<boolean> {
  const { location, originTarget } = args
  let targetEnvId: string | null
  if (location.environmentId) {
    const resolved = await resolvePinnedRedirectTarget({
      originTarget,
      pairedEnvId: location.environmentId,
      pairedServerFingerprint: location.peerFingerprint
    })
    if (args.signal?.aborted) {
      return false
    }
    if (!resolved) {
      return args.openPreview(args.inferredHostId)
    }
    targetEnvId = resolved.kind === 'environment' ? resolved.environmentId : null
  } else {
    targetEnvId = originTarget.kind === 'environment' ? originTarget.environmentId : null
  }
  return focusTerminal(
    location.handle,
    targetEnvId,
    {
      gone: () => args.openPreview(args.inferredHostId),
      lookupFailure: (failure: LookupFailure) => showLookupFailure(failure, args.title)
    },
    args.signal
  )
}

async function openPairedServerRedirect(args: {
  worker: OpenableWorker
  target: RuntimeClientTarget
  pairedEnvId: string
  pairedServerFingerprint: string | undefined
  archivedPreview: BotWorkerArchivedPreviewContext
  inferredHostId: ExecutionHostId | null
  openPreview: (inferredHostId?: ExecutionHostId | null) => boolean
  retry: () => Promise<boolean>
  signal?: AbortSignal
}): Promise<boolean> {
  const { worker, pairedEnvId, pairedServerFingerprint, archivedPreview, openPreview } = args
  const resolvedTarget = await resolvePinnedRedirectTarget({
    originTarget: args.target,
    pairedEnvId,
    pairedServerFingerprint
  })
  if (args.signal?.aborted) {
    return false
  }
  if (!resolvedTarget) {
    return openPreview(args.inferredHostId)
  }
  let redirected: OrchestrationPartyLocationResult
  try {
    redirected = await callRuntimeRpc(
      resolvedTarget,
      'orchestration.partyLocation',
      { address: `dispatch:${worker.dispatchId}` },
      { timeoutMs: 5_000 }
    )
  } catch (error) {
    if (args.signal?.aborted) {
      return false
    }
    if (provesTerminalGone(error)) {
      return openPreview(args.inferredHostId)
    }
    showLookupFailure(isRuntimeCompatBlockError(error) ? 'update' : 'unreachable', worker.title)
    return false
  }
  if (args.signal?.aborted) {
    return false
  }
  if (redirected.location?.kind === 'terminal') {
    return focusLocatedTerminal({
      location: redirected.location,
      originTarget: resolvedTarget,
      title: worker.title,
      inferredHostId: args.inferredHostId,
      openPreview,
      signal: args.signal
    })
  }
  if (redirected.location?.kind === 'chat') {
    const chatVerdict = resolveLocalChatVerdict({
      worktreeId: redirected.location.worktreeId,
      hostVerdict: redirected.checkoutIdentity,
      archivedPreview
    })
    if (chatVerdict !== 'replaced' && (archivedPreview.isLive || chatVerdict === 'exact')) {
      return openStructuredChatWithFallback({
        workspaceId: redirected.location.worktreeId,
        sessionId: redirected.location.sessionId,
        openTarget: resolvedTarget,
        retry: args.retry,
        fallback: () => openPreview(args.inferredHostId),
        expectedWorktreeInstanceId:
          redirected.worktreeInstanceId ?? archivedPreview.worktreeInstanceId,
        signal: args.signal
      })
    }
  }
  return openPreview(args.inferredHostId)
}

export async function openOrchestrationWorkerWithArchivePreview(args: {
  worker: OpenableWorker
  target: RuntimeClientTarget
  archivedPreview: BotWorkerArchivedPreviewContext
  revealGoneWorkspace: () => boolean | Promise<boolean>
  openTranscript: (
    dispatchId: string,
    target: RuntimeClientTarget,
    noLog: () => boolean | Promise<boolean>,
    signal?: AbortSignal
  ) => Promise<boolean>
  retry: () => Promise<boolean>
  signal?: AbortSignal
}): Promise<boolean> {
  const { worker, target, archivedPreview, signal } = args
  const openPreview = (inferredHostId?: ExecutionHostId | null) =>
    openWorkerArchivePreview(worker, target, archivedPreview, inferredHostId)
  const verdict = checkoutIdentityVerdict(
    worker.worktreeId,
    archivedPreview.worktreeInstanceId,
    archivedPreview.startedAt
  )
  if (
    worker.host !== 'remote' &&
    worker.chatSessionId &&
    worker.worktreeId &&
    (archivedPreview.isLive || verdict === 'exact')
  ) {
    return openStructuredChatWithFallback({
      workspaceId: worker.worktreeId,
      sessionId: worker.chatSessionId,
      openTarget: target,
      retry: args.retry,
      fallback: () => openPreview(),
      signal
    })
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
    return focusLocatedTerminal({
      location: located.location,
      originTarget: target,
      title: worker.title,
      inferredHostId,
      openPreview,
      signal
    })
  }
  if (located.location?.kind === 'chat') {
    const chatVerdict = resolveLocalChatVerdict({
      worktreeId: located.location.worktreeId,
      hostVerdict: located.checkoutIdentity,
      archivedPreview
    })
    if (chatVerdict === 'replaced' || (!archivedPreview.isLive && chatVerdict !== 'exact')) {
      return openPreview(inferredHostId)
    }
    return openStructuredChatWithFallback({
      workspaceId: located.location.worktreeId,
      sessionId: located.location.sessionId,
      openTarget: target,
      retry: args.retry,
      fallback: () => openPreview(inferredHostId),
      expectedWorktreeInstanceId: located.worktreeInstanceId ?? archivedPreview.worktreeInstanceId,
      signal
    })
  }
  if (!located.location && located.pairedServer) {
    return openPairedServerRedirect({
      worker,
      target,
      pairedEnvId: located.pairedServer,
      pairedServerFingerprint: located.pairedServerFingerprint,
      archivedPreview,
      inferredHostId,
      openPreview,
      retry: args.retry,
      signal
    })
  }
  const effectiveVerdict = located.checkoutIdentity ?? verdict
  // Fail safe to read-only archive preview whenever checkout identity is missing, replaced, or ambiguous.
  if (
    effectiveVerdict !== 'exact' ||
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
    fallback ??= args.openTranscript(worker.dispatchId, target, args.revealGoneWorkspace, signal)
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
