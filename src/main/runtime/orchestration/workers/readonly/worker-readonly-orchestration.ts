import { ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type {
  WorkerReadOnlyBaseline,
  WorkerReadOnlyStartReceipt
} from '../../../../../shared/orchestration/workers/worker-readonly-contract'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import {
  captureWorktreeReadOnlyBaseline,
  verifyWorktreeReadOnlyOnDone,
  type WorktreePathRuntime
} from './worker-readonly-git-capture'
import { resolveWorkerReadOnlyGuarantee } from './worker-readonly-git-snapshot'
import {
  parseWorkerReadOnlyStartOptions,
  withWorkerDoneReadOnlyVerification
} from './worker-readonly-options'

type PendingCarriedBaselineCapture = () => Promise<WorkerReadOnlyStartReceipt | undefined>

const pendingCarriedBriefBaselineCaptures = new Map<string, PendingCarriedBaselineCapture>()

/** Capture a carried-brief worker's post-Setup read-only baseline right before returning its brief. */
export async function captureReadOnlyBaselineBeforeCarriedBrief(
  dispatchId: string
): Promise<WorkerReadOnlyStartReceipt | undefined> {
  const capture = pendingCarriedBriefBaselineCaptures.get(dispatchId)
  if (!capture) {
    return undefined
  }
  try {
    // Keep the entry in the map while awaiting so concurrent brief calls join the same promise.
    return await capture()
  } finally {
    if (pendingCarriedBriefBaselineCaptures.get(dispatchId) === capture) {
      pendingCarriedBriefBaselineCaptures.delete(dispatchId)
    }
  }
}

export function clearPendingCarriedBriefBaselineCapture(dispatchId: string): void {
  pendingCarriedBriefBaselineCaptures.delete(dispatchId)
}

export function assertServerSupportsWorkerReadOnly(
  serverName: string,
  supported: boolean | undefined
): void {
  if (!supported) {
    throw new OrchestrationError(
      'incompatible_runtime',
      `Connected server ${serverName} does not support --readonly workers. Update Orca on ${serverName} and try again.`,
      { effectsApplied: false }
    )
  }
}

export function serverHasWorkerReadOnlyCapability(capabilities?: readonly string[]): boolean {
  return Boolean(capabilities?.includes(ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY))
}

export async function captureLocalPreLaunchReadOnlyBaseline(args: {
  runtime: WorktreePathRuntime
  db: OrchestrationDb
  readonly: boolean | undefined
  createsWorktree: boolean
  requestedWorktree: string
  coordinatorWorktreeId: string
  worktreeId: string | undefined
  dispatchId: string
}): Promise<WorkerReadOnlyBaseline | undefined> {
  if (!args.readonly || args.createsWorktree || !args.worktreeId) {
    return undefined
  }
  const sharedWorktree =
    args.requestedWorktree === 'current' ||
    args.worktreeId === args.coordinatorWorktreeId ||
    args.db.hasOtherActiveWorkerInWorktree(args.worktreeId, args.dispatchId)
  return captureWorktreeReadOnlyBaseline(args.runtime, args.worktreeId, sharedWorktree)
}

export async function finalizeLocalWorkerReadOnlyStart(args: {
  runtime: WorktreePathRuntime
  db: OrchestrationDb
  readonly: boolean | undefined
  createsWorktree: boolean
  requestedWorktree: string
  coordinatorWorktreeId: string
  worktreeId: string
  dispatchId: string
  mode: 'structured' | 'terminal'
  agent: string | null | undefined
  reusesTerminal: boolean
  setupOverlaps?: boolean
  preLaunchBaseline: WorkerReadOnlyBaseline | undefined
}): Promise<WorkerReadOnlyStartReceipt | undefined> {
  if (!args.readonly) {
    return undefined
  }
  const sharedWorktree =
    Boolean(args.setupOverlaps) ||
    (!args.createsWorktree &&
      (args.requestedWorktree === 'current' ||
        args.worktreeId === args.coordinatorWorktreeId ||
        args.db.hasOtherActiveWorkerInWorktree(args.worktreeId, args.dispatchId)))
  const baseline =
    args.preLaunchBaseline && !(args.setupOverlaps && args.preLaunchBaseline.kind === 'git')
      ? args.preLaunchBaseline
      : await captureWorktreeReadOnlyBaseline(args.runtime, args.worktreeId, sharedWorktree)
  const receipt = resolveWorkerReadOnlyGuarantee({
    mode: args.mode,
    agent: args.agent ?? null,
    reusesTerminal: args.reusesTerminal,
    baseline
  })
  args.db.recordWorkerReadOnlyState(args.dispatchId, {
    baseline,
    sessionPolicy: receipt.sessionPolicy
  })
  return receipt
}

export function createLocalReadOnlyTracker(args: {
  runtime: WorktreePathRuntime
  db: OrchestrationDb
  readonly: boolean | undefined
  createsWorktree: boolean
  requestedWorktree: string
  coordinatorWorktreeId: string
  dispatchId: string
}) {
  let preLaunchBaseline: WorkerReadOnlyBaseline | undefined
  return {
    captureBeforeLaunch: async (worktreeId: string | undefined): Promise<void> => {
      preLaunchBaseline = await captureLocalPreLaunchReadOnlyBaseline({ ...args, worktreeId })
    },
    finalizePlacement: async (
      worktreeId: string,
      mode: 'structured' | 'terminal',
      agent: string | null | undefined,
      reusesTerminal: boolean,
      setup: { state: string; startupPolicy: string },
      startupPromptCarried = false
    ): Promise<{
      receipt: WorkerReadOnlyStartReceipt | undefined
      beforeHandOver?: () => Promise<WorkerReadOnlyStartReceipt | undefined>
    }> => {
      const waitsForSetup = setup.state === 'running' && setup.startupPolicy === 'wait-for-setup'
      const setupOverlaps =
        setup.state === 'running' &&
        (setup.startupPolicy !== 'wait-for-setup' || startupPromptCarried)
      const receipt = await finalizeLocalWorkerReadOnlyStart({
        ...args,
        worktreeId,
        mode,
        agent,
        reusesTerminal,
        setupOverlaps,
        preLaunchBaseline
      })
      if (!args.readonly || !waitsForSetup) {
        return { receipt }
      }
      const capturePostSetup = () =>
        finalizeLocalWorkerReadOnlyStart({
          ...args,
          worktreeId,
          mode,
          agent,
          reusesTerminal,
          setupOverlaps: false,
          preLaunchBaseline: undefined
        })
      if (startupPromptCarried) {
        // Carried-brief terminal workers fetch their brief as soon as Setup ends; capture before
        // returning the brief so post-brief worker edits are never absorbed into the baseline.
        // Keep the pending capture registered if readiness settles on turn_started before brief fetch.
        let capturedPromise: Promise<WorkerReadOnlyStartReceipt | undefined> | undefined
        const captureOnce = () => (capturedPromise ??= capturePostSetup())
        pendingCarriedBriefBaselineCaptures.set(args.dispatchId, captureOnce)
        return {
          receipt,
          beforeHandOver: async () => (capturedPromise ? await capturedPromise : undefined)
        }
      }
      return { receipt, beforeHandOver: capturePostSetup }
    }
  }
}

export function createFederatedReadOnlyCapture(args: {
  runtime: WorktreePathRuntime
  db: OrchestrationDb
  params: { readonly?: boolean; dispatchId: string; terminal?: string }
  createsWorktree: boolean
  worktreeId: string
  agent: string | null | undefined
  setup: { state: string; startupPolicy: string }
}) {
  const { setup, params, ...rest } = args
  const captureArgs = {
    ...rest,
    readonly: params.readonly,
    dispatchId: params.dispatchId,
    reusesTerminal: Boolean(params.terminal)
  }
  const waitsForSetup = setup.state === 'running' && setup.startupPolicy === 'wait-for-setup'
  const state: { receipt: WorkerReadOnlyStartReceipt | undefined } = { receipt: undefined }
  return {
    get receipt() {
      return state.receipt
    },
    captureInitial: async () => {
      state.receipt = await captureFederatedAttachmentReadOnly({
        ...captureArgs,
        setupOverlaps: setup.state === 'running' && !waitsForSetup
      })
    },
    captureAfterSetup: async () => {
      if (waitsForSetup) {
        state.receipt = await captureFederatedAttachmentReadOnly({
          ...captureArgs,
          setupOverlaps: false
        })
      }
    }
  }
}

export async function captureFederatedAttachmentReadOnly(args: {
  runtime: WorktreePathRuntime
  db: OrchestrationDb
  readonly: boolean | undefined
  createsWorktree: boolean
  worktreeId: string
  dispatchId: string
  agent: string | null | undefined
  reusesTerminal: boolean
  setupOverlaps?: boolean
}): Promise<WorkerReadOnlyStartReceipt | undefined> {
  if (!args.readonly) {
    return undefined
  }
  const sharedWorktree =
    Boolean(args.setupOverlaps) ||
    (!args.createsWorktree &&
      args.db.hasOtherActiveWorkerInWorktree(args.worktreeId, args.dispatchId))
  const baseline = await captureWorktreeReadOnlyBaseline(
    args.runtime,
    args.worktreeId,
    sharedWorktree
  )
  args.db.recordRemoteAttachmentReadOnlyBaseline(args.dispatchId, baseline)
  return resolveWorkerReadOnlyGuarantee({
    mode: 'terminal',
    agent: args.agent ?? null,
    reusesTerminal: args.reusesTerminal,
    baseline
  })
}

export function inheritTerminalRetryReadOnly<
  T extends { retryOf?: string; terminal?: string; readonly?: boolean }
>(db: OrchestrationDb, taskId: string | undefined, params: T): T {
  if (!params.retryOf || !params.terminal || params.readonly !== undefined) {
    return params
  }
  const priorContext = db.getDispatchContextById(params.retryOf)
  if (!priorContext || (taskId !== undefined && priorContext.task_id !== taskId)) {
    return params
  }
  const prior = parseWorkerReadOnlyStartOptions(db.getWorkerDispatch(params.retryOf)?.start_options)
  return prior.readonly ? { ...params, readonly: true } : params
}

export async function applyWorkerDoneReadOnlyVerification<
  T extends { type?: string; payload?: string }
>(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string | undefined,
  params: T
): Promise<T> {
  if (params.type !== 'worker_done') {
    return params
  }
  if (dispatchId) {
    clearPendingCarriedBriefBaselineCapture(dispatchId)
  }
  const workerDispatch = dispatchId ? db.getWorkerDispatch(dispatchId) : undefined
  const readOnlyOptions = parseWorkerReadOnlyStartOptions(workerDispatch?.start_options)
  const isSharedWorktree = () =>
    Boolean(
      workerDispatch?.worktree_id &&
      dispatchId &&
      db.hasConcurrentWorkerInWorktree(workerDispatch.worktree_id, dispatchId)
    )
  const verification = readOnlyOptions.readonly
    ? await verifyWorktreeReadOnlyOnDone({
        runtime,
        worktreeId: workerDispatch?.worktree_id,
        baseline: readOnlyOptions.baseline,
        sessionPolicy: readOnlyOptions.sessionPolicy,
        sharedAtDone: isSharedWorktree(),
        isSharedAfterCapture: isSharedWorktree
      })
    : undefined
  const nextPayload = withWorkerDoneReadOnlyVerification(params.payload, verification)
  return nextPayload !== params.payload ? { ...params, payload: nextPayload } : params
}
