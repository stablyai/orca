import { existsSync } from 'node:fs'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { spawnHeavyWorker } from '../../../utility-worker-host/heavy-worker-spawn'
import type { HostedWorkerThread } from '../../../utility-worker-host/utility-worker-host-protocol'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../../worker-threads/worker-thread-request-queue'
import {
  reconcileMobileSessionBatch,
  type AcceptedMobileSnapshotBase,
  type MobileSessionReconciledFrame,
  type MobileSessionReconciliationBatchInput,
  type MobileSessionReconciliationBatchResult
} from './mobile-session-reconciliation-batch'
import type {
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
} from './mobile-session-reconciliation-worker-protocol'

const WORKER_FILENAME = 'mobile-session-reconciliation-worker-entry.js'
const WORKER_TIMEOUT_MS = 15_000
const IDLE_TEARDOWN_MS = 30_000

/** Avoid worker IPC overhead on single-workspace steady-state syncs. */
export const MOBILE_RECONCILIATION_WORKER_MIN_BATCH = 8

export type PrecomputedMobileSessionBatch = {
  byFrame: Map<
    RuntimeMobileSessionTabsPublication,
    {
      item: MobileSessionReconciledFrame
      capturedExisting: RuntimeMobileSessionTabsSnapshot | undefined
      capturedAccepted: unknown
    }
  >
  includeTitlePublisher: boolean
}

let loggedFallback = false

function logFallbackOnce(reason: unknown): void {
  if (loggedFallback) {
    return
  }
  loggedFallback = true
  console.warn(
    '[mobile-session-tabs] Reconciliation worker unavailable; falling back in-process:',
    reason
  )
}

function createWorker(): HostedWorkerThread {
  const path = resolveWorkerThreadEntryPath(currentWorkerEntryLayout(__dirname), WORKER_FILENAME)
  if (!existsSync(path)) {
    throw new Error(`Mobile session reconciliation worker entry not found: ${path}`)
  }
  return spawnHeavyWorker(path, { name: 'orca-mobile-session-reconciliation' })
}

let queue: WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> | null = null

function getQueue(): WorkerThreadRequestQueue<
  MobileSessionReconciliationWorkerRequest,
  MobileSessionReconciliationWorkerResponse
> {
  queue ??= new WorkerThreadRequestQueue({
    factory: createWorker,
    idleTeardownMs: IDLE_TEARDOWN_MS,
    maxConsecutiveDeaths: 3,
    awaitRetirement: true,
    createUnavailableError: (message) =>
      new Error(`Mobile session reconciliation worker unavailable: ${message}`),
    describeTimeout: (timeoutMs) =>
      `Mobile session reconciliation worker timed out after ${timeoutMs}ms`,
    describeExit: (code) => `Mobile session reconciliation worker exited with code ${code}`,
    describeCrashLoop: (error) =>
      `Mobile session reconciliation worker crashed repeatedly: ${error}`,
    onUnavailable: (error) => logFallbackOnce(error)
  })
  return queue
}

export async function reconcileMobileSessionBatchOffMain(
  batch: MobileSessionReconciliationBatchInput
): Promise<MobileSessionReconciliationBatchResult> {
  try {
    const response = await getQueue().dispatch((id) => ({ id, batch }), WORKER_TIMEOUT_MS)
    if (!response.ok) {
      throw new Error(response.error)
    }
    loggedFallback = false
    return response.result
  } catch (error) {
    logFallbackOnce(error)
    return reconcileMobileSessionBatch(batch)
  }
}

export async function prepareEligibleMobileSessionBatchOffMain(args: {
  snapshots: readonly RuntimeMobileSessionTabsPublication[]
  publishedSnapshots?: readonly RuntimeMobileSessionTabsPublication[]
  includeTitlePublisher: boolean
  isRemovedWorktree: (worktreeId: string) => boolean
  getExistingSnapshot: (worktreeId: string) => RuntimeMobileSessionTabsSnapshot | undefined
  getAcceptedSnapshot: (
    worktreeId: string
  ) => (AcceptedMobileSnapshotBase & Record<string, unknown>) | undefined
  hasHostAuthoritativeTerminalMembership: (worktreeId: string) => boolean
}): Promise<PrecomputedMobileSessionBatch | null> {
  const eligibleFrames: RuntimeMobileSessionTabsPublication[] = []
  const existingByWorktree: Record<string, RuntimeMobileSessionTabsSnapshot> = {}
  const acceptedByWorktree: Record<string, AcceptedMobileSnapshotBase> = {}
  const capturedExisting = new Map<
    RuntimeMobileSessionTabsPublication,
    RuntimeMobileSessionTabsSnapshot | undefined
  >()
  const capturedAccepted = new Map<RuntimeMobileSessionTabsPublication, unknown>()
  for (const frame of args.snapshots) {
    if (args.isRemovedWorktree(frame.worktree)) {
      continue
    }
    const existing = args.getExistingSnapshot(frame.worktree)
    if (existing && !existing.tabs.every((tab) => tab.type === 'agent-session')) {
      continue
    }
    if (
      frame.tabs.some((tab) => tab.type === 'terminal') &&
      args.hasHostAuthoritativeTerminalMembership(frame.worktree)
    ) {
      continue
    }
    eligibleFrames.push(frame)
    capturedExisting.set(frame, existing)
    if (existing) {
      existingByWorktree[frame.worktree] = existing
    }
    const accepted = args.getAcceptedSnapshot(frame.worktree)
    capturedAccepted.set(frame, accepted)
    if (accepted) {
      acceptedByWorktree[frame.worktree] = {
        publicationEpoch: accepted.publicationEpoch,
        rendererVersion: accepted.rendererVersion,
        ...(accepted.worktreeInstanceId !== undefined
          ? { worktreeInstanceId: accepted.worktreeInstanceId }
          : {}),
        ...(accepted.browserPageInventory !== undefined
          ? { browserPageInventory: accepted.browserPageInventory }
          : {})
      }
    }
  }
  if (eligibleFrames.length < MOBILE_RECONCILIATION_WORKER_MIN_BATCH) {
    return null
  }
  const result = await reconcileMobileSessionBatchOffMain({
    frames: eligibleFrames,
    existingByWorktree,
    acceptedByWorktree,
    includeTitlePublisher: args.includeTitlePublisher,
    ...(args.publishedSnapshots && args.publishedSnapshots !== args.snapshots
      ? { publishedSnapshots: args.publishedSnapshots }
      : {})
  })
  const byFrame: PrecomputedMobileSessionBatch['byFrame'] = new Map()
  for (let index = 0; index < eligibleFrames.length; index++) {
    const frame = eligibleFrames[index]!
    byFrame.set(frame, {
      item: result.items[index]!,
      capturedExisting: capturedExisting.get(frame),
      capturedAccepted: capturedAccepted.get(frame)
    })
  }
  return { byFrame, includeTitlePublisher: args.includeTitlePublisher }
}

export function applyPrecomputedMobileSessionFrame(args: {
  frame: RuntimeMobileSessionTabsPublication
  existing: RuntimeMobileSessionTabsSnapshot | undefined
  item: MobileSessionReconciledFrame
  includeTitlePublisher: boolean
  authoritativeWindowId: number | null
  rendererGeneration: string | null | undefined
  reconcileChat: (
    snapshot: RuntimeMobileSessionTabsSnapshot,
    existing: RuntimeMobileSessionTabsSnapshot | undefined
  ) => RuntimeMobileSessionTabsSnapshot
  storeReconciledChatSnapshot: (worktree: string, snapshot: RuntimeMobileSessionTabsSnapshot) => void
  setWithPtyIds: (
    worktree: string,
    snapshot: RuntimeMobileSessionTabsSnapshot,
    ptyIds: readonly string[]
  ) => void
  setAccepted: (
    worktree: string,
    entry: {
      publicationEpoch: string
      rendererVersion: number
      rendererTabCount: number
      rendererTabIdentityKeys: ReadonlySet<string>
      worktreeInstanceId?: string
      browserPageInventory?: RuntimeMobileSessionTabsSnapshot['browserPageInventory']
      titlePublisher?: {
        windowId: number
        rendererGeneration: string
        surfaceIds: Set<string>
      }
    }
  ) => void
  deleteAccepted: (worktree: string) => void
  resyncWorktreeIds: Set<string>
  changedWorktreeIds: Set<string>
  precomputedChangedResolved: Set<string>
}): void {
  const { frame, existing, item } = args
  if (item.status === 'skip') {
    return
  }
  if (item.status === 'resync') {
    args.resyncWorktreeIds.add(frame.worktree)
    args.deleteAccepted(frame.worktree)
    return
  }
  const stamped = item.unchangedFromFrame ? frame : item.snapshot!
  const chatReconciled = args.reconcileChat(stamped, existing)
  if (chatReconciled !== stamped) {
    args.storeReconciledChatSnapshot(frame.worktree, chatReconciled)
  } else {
    args.setWithPtyIds(frame.worktree, stamped, item.ptyIds)
    if (item.changed) {
      args.changedWorktreeIds.add(frame.worktree)
    }
    args.precomputedChangedResolved.add(frame.worktree)
  }
  args.setAccepted(frame.worktree, {
    publicationEpoch: frame.publicationEpoch,
    rendererVersion: frame.snapshotVersion,
    rendererTabCount: item.rendererTabCount,
    rendererTabIdentityKeys: new Set(item.rendererTabIdentityKeys),
    ...(stamped.worktreeInstanceId !== undefined
      ? { worktreeInstanceId: stamped.worktreeInstanceId }
      : {}),
    ...(stamped.browserPageInventory !== undefined
      ? { browserPageInventory: stamped.browserPageInventory }
      : {}),
    ...(args.includeTitlePublisher
      ? {
          titlePublisher: {
            windowId: args.authoritativeWindowId!,
            rendererGeneration: args.rendererGeneration!,
            surfaceIds: new Set(item.titlePublisherSurfaceIds ?? [])
          }
        }
      : {})
  })
}
