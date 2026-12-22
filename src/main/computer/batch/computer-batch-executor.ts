import { randomUUID } from 'node:crypto'
import { translateComputerBatchStep } from '#shared/computer/computer-batch-translation'
import type {
  ComputerBatchApprovalRequest,
  ComputerBatchResult,
  ComputerBatchRun,
  ComputerBatchState,
  ComputerBatchStepEvent,
  ComputerBatchStepResult,
  ComputerCancelRunResult
} from '#shared/computer/computer-batch-types'
import type {
  ComputerActionMetadata,
  ComputerProviderCapabilities,
  ComputerSnapshotResult
} from '#shared/computer/computer-use-runtime-types'
import { computerTypeTextTargetUnsupportedMessage } from '#shared/computer/computer-use-type-text-target'
import { normalizeComputerActionResult } from '../action-contracts/computer-action-verification-normalization'
import { validateComputerProviderActionParams } from '../action-contracts/computer-provider-action-validation'
import type { ComputerTreeBaselines } from '../computer-snapshot-tree-diff'
import { RuntimeClientError } from '../runtime-client-error'

const DEFAULT_IMAGE_MAX_EDGE = 1280
const MAX_REMEMBERED_STOPS = 32

/** What a provider must offer to run batches; today only the macOS helper does. */
export type ComputerBatchProvider = {
  capabilities(): Promise<ComputerProviderCapabilities>
  runSteps(params: unknown, onEvent?: (event: unknown) => void): Promise<unknown>
  cancelRun(runId: string | undefined): Promise<boolean>
}

type HelperStepResult = {
  ok: boolean
  code?: string
  message?: string
  action?: ComputerActionMetadata
}

type HelperBatchReply = {
  results: HelperStepResult[]
  stoppedAt?: number
  interrupted?: 'user_stop'
  needsApproval?: ComputerBatchApprovalRequest
  state?: ComputerSnapshotResult
  stateError?: { code: string; message: string }
  timings: {
    stepMs: number[]
    settleMs: number
    observeMs: number
    totalMs: number
    settled: boolean
  }
}

// Stops that named a batch before it reached the helper.
const stopsBeforeSend = new Set<string>()

export function isComputerBatchProvider(provider: object): provider is ComputerBatchProvider {
  return 'runSteps' in provider && 'cancelRun' in provider
}

export async function cancelComputerBatch(
  provider: object | null,
  runId: string | undefined
): Promise<ComputerCancelRunResult> {
  if (runId) {
    stopsBeforeSend.add(runId)
    if (stopsBeforeSend.size > MAX_REMEMBERED_STOPS) {
      for (const oldest of stopsBeforeSend) {
        stopsBeforeSend.delete(oldest)
        break
      }
    }
  }
  if (!provider || !isComputerBatchProvider(provider)) {
    return { cancelled: false }
  }
  return { cancelled: await provider.cancelRun(runId) }
}

export async function runComputerBatch(
  provider: object,
  request: ComputerBatchRun,
  baselines: ComputerTreeBaselines,
  onStep?: (event: ComputerBatchStepEvent) => void
): Promise<ComputerBatchResult> {
  if (!isComputerBatchProvider(provider)) {
    throw new RuntimeClientError('unsupported_capability', 'Step batches run only on macOS for now')
  }
  const runId = request.runId ?? randomUUID()
  const capabilities = await provider.capabilities()
  const batchSupport = capabilities.supports?.batch
  // Why: an older helper ignores the approval list and would run the batch on any app.
  if (request.approvedApps && !batchSupport?.approval) {
    throw new RuntimeClientError(
      'unsupported_capability',
      'This Orca Computer Use helper cannot check app approvals; rebuild or update it'
    )
  }
  const steps = request.steps.map((step) => translateComputerBatchStep(step, request))
  // Every step is checked before any runs, so a refused step never leaves half a batch applied.
  for (const [index, step] of steps.entries()) {
    try {
      if (step.method === 'wait' || step.method === 'getAppState' || step.method === 'launchApp') {
        continue
      }
      await validateComputerProviderActionParams(step.method, step.params)
      if (step.method === 'typeText' && step.params.elementIndex !== undefined) {
        const unsupported = computerTypeTextTargetUnsupportedMessage(capabilities)
        if (unsupported) {
          throw new RuntimeClientError('unsupported_capability', unsupported)
        }
      }
    } catch (error) {
      if (error instanceof RuntimeClientError) {
        throw new RuntimeClientError(error.code, `Step ${index}: ${error.message}; nothing was run`)
      }
      throw error
    }
  }
  if (stopsBeforeSend.delete(runId)) {
    return stoppedBeforeStart(runId)
  }

  const tree = request.after?.tree ?? 'diff'
  const image = request.after?.image
  const wantsImage = image !== undefined && image !== false
  const imageOptions = typeof image === 'object' ? image : {}
  const sentAt = performance.now()
  const wantsEvents = request.events === true && onStep !== undefined && batchSupport?.events
  const forwardStep = (event: unknown): void => {
    if (event && typeof event === 'object' && 'index' in event) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper's step event has this shape; only Orca's own overlay reads it.
      onStep?.({ ...(event as Omit<ComputerBatchStepEvent, 'runId'>), runId })
    }
  }
  const params = {
    runId,
    steps,
    ...(request.approvedApps ? { approvedApps: request.approvedApps } : {}),
    ...(wantsEvents ? { events: true } : {}),
    ...(wantsEvents && request.pointerLeadMs ? { pointerLeadMs: request.pointerLeadMs } : {}),
    after:
      tree === 'none' && !wantsImage
        ? false
        : {
            noScreenshot: !wantsImage,
            ...(wantsImage
              ? {
                  screenshotFormat: imageOptions.format ?? 'jpeg',
                  screenshotMaxEdge: imageOptions.maxEdge ?? DEFAULT_IMAGE_MAX_EDGE,
                  ...(imageOptions.scale !== undefined
                    ? { screenshotScale: imageOptions.scale }
                    : {})
                }
              : {})
          },
    ...(request.settleMaxMs !== undefined ? { settleMaxMs: request.settleMaxMs } : {})
  }
  const result = await provider
    .runSteps(params, wantsEvents ? forwardStep : undefined)
    // A stop that came while the batch ran is spent; kept, it would end the next batch given this id.
    .finally(() => stopsBeforeSend.delete(runId))
  const roundTripMs = performance.now() - sentAt
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the helper's runSteps reply has this shape; sibling provider calls cast the same way.
  const reply = result as HelperBatchReply
  const helperMs = reply.timings.totalMs
  return {
    runId,
    results: reply.results.map(stepResult),
    ...(reply.stoppedAt !== undefined ? { stoppedAt: reply.stoppedAt } : {}),
    ...(reply.interrupted ? { interrupted: reply.interrupted } : {}),
    ...(reply.needsApproval
      ? { interrupted: 'needs_approval' as const, approval: reply.needsApproval }
      : {}),
    ...(reply.state ? { state: batchState(reply.state, request, tree, baselines) } : {}),
    ...(reply.stateError ? { stateNote: reply.stateError.message } : {}),
    timings: {
      stepMs: reply.timings.stepMs,
      settleMs: reply.timings.settleMs,
      observeMs: reply.timings.observeMs,
      settled: reply.timings.settled,
      helperMs,
      transportMs: Math.max(0, Math.round((roundTripMs - helperMs) * 10) / 10)
    }
  }
}

function stoppedBeforeStart(runId: string): ComputerBatchResult {
  return {
    runId,
    results: [],
    stoppedAt: 0,
    interrupted: 'user_stop',
    timings: { stepMs: [], settleMs: 0, observeMs: 0, settled: true, helperMs: 0, transportMs: 0 }
  }
}

// Reasons that mean the step probably did not do what was asked, as opposed to "could not be read back".
const DOUBTFUL_REASONS = new Set([
  'suspected_noop',
  'text_mismatch',
  'scroll_direction_mismatch',
  'focus_not_text_field',
  'window_changed'
])

function stepResult(step: HelperStepResult): ComputerBatchStepResult {
  if (!step.ok) {
    return { ok: false, code: step.code ?? 'accessibility_error', note: step.message }
  }
  if (!step.action) {
    return { ok: true }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the normalizer reads only `action`, which is all a batch step carries.
  const normalized = normalizeComputerActionResult({ action: step.action } as never).action
  const verification = normalized?.verification
  if (verification?.state === 'verified') {
    return { ok: true, note: 'verified' }
  }
  if (verification?.state === 'unverified' && DOUBTFUL_REASONS.has(verification.reason)) {
    return { ok: true, note: `unverified: ${verification.reason}` }
  }
  return { ok: true }
}

function batchState(
  raw: ComputerSnapshotResult,
  request: ComputerBatchRun,
  tree: 'diff' | 'full' | 'none',
  baselines: ComputerTreeBaselines
): ComputerBatchState {
  // Why not for 'none': a tree the caller never received must not become what the next diff is against.
  const applied =
    tree === 'none'
      ? raw
      : baselines.apply(
          { session: request.session, worktree: request.worktree, treeDiff: tree === 'diff' },
          raw
        )
  const { snapshot, screenshot } = applied
  const capture = raw.screenshotStatus
  return {
    app: snapshot.app.name,
    pid: snapshot.app.pid,
    window: snapshot.window.title,
    windowId: snapshot.window.id ?? null,
    tree: tree === 'none' ? '' : snapshot.treeText,
    isDiff: tree !== 'none' && snapshot.treeDiff !== undefined,
    elementCount: snapshot.elementCount,
    focusedElement: snapshot.focusedElementId,
    ...(screenshot
      ? {
          image: {
            data: screenshot.data,
            format: screenshot.format,
            width: screenshot.width,
            height: screenshot.height,
            scale: screenshot.scale
          }
        }
      : {}),
    ...(capture?.state === 'failed'
      ? { imageNote: `Screenshot failed (${capture.code}): ${capture.message}` }
      : {})
  }
}
