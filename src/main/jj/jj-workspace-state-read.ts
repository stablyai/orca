import type { CheckoutVcsClassification } from '#shared/jj/checkout-vcs-classification'
import type {
  JjRefreshResult,
  JjSnapshotRead,
  JjWorkspaceState
} from '#shared/jj/jj-workspace-state'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { createAbortError } from '../git/command-runner/process-capture/abort-error'
import { extractExecError } from '../git/command-runner/process-capture/exec-error'
import { classifyCheckoutVcs, type CheckoutGitExecFile } from './jj-checkout-classifier'
import { isJjOperationDivergedError, jjExecFileAsync, type JjExecFile } from './jj-exec-file'
import { readJjWorkspaceSnapshot } from './jj-workspace-snapshot-read'
import { errorMessage } from '#shared/errors/error-message'

// One bound for the whole request; each jj process also has its own shorter timeout.
const JJ_REQUEST_BUDGET_MS = 45_000

export type JjWorkspaceRequestOptions = {
  gitExec: CheckoutGitExecFile
  signal?: AbortSignal
  wslDistro?: string
  exec?: JjExecFile
}

export type JjRefreshOptions = JjWorkspaceRequestOptions & {
  /**
   * Whether this host may write to the jj repo now. Asked when the request arrives and again just
   * before jj records the files, so a host that turns jj writes off stops a queued Refresh.
   */
  mayWrite: () => boolean
  /**
   * Whether Orca still has the workspace this caller selected, checked just before jj records the
   * files. False ends the shared Refresh with `target-changed`; asking again starts a new one.
   */
  stillSelected?: () => Promise<boolean>
}

function requestBudget(): AbortSignal {
  return AbortSignal.timeout(JJ_REQUEST_BUDGET_MS)
}

function combined(budget: AbortSignal, caller: AbortSignal | undefined): AbortSignal {
  return caller ? AbortSignal.any([caller, budget]) : budget
}

/** Stops waiting when the caller gives up or the budget runs out, even if a filesystem call is stuck. */
async function settleWithin<T>(
  work: Promise<T>,
  budget: AbortSignal,
  caller: AbortSignal | undefined
): Promise<T> {
  try {
    return await waitForPromiseWithSignal(work, combined(budget, caller))
  } catch (err) {
    if (caller?.aborted) {
      throw createAbortError()
    }
    if (budget.aborted) {
      throw new Error('Timed out waiting for jj.')
    }
    throw err
  }
}

async function readSnapshot(
  checkoutPath: string,
  exec: JjExecFile,
  signal: AbortSignal,
  refreshWarning: string | undefined
): Promise<JjSnapshotRead> {
  try {
    const snapshot = await readJjWorkspaceSnapshot(checkoutPath, { exec, signal })
    return refreshWarning ? { status: 'ok', snapshot, refreshWarning } : { status: 'ok', snapshot }
  } catch (err) {
    const { stderr } = extractExecError(err)
    return {
      status: 'error',
      reason: isJjOperationDivergedError(stderr) ? 'operation-diverged' : 'read-failed',
      message: (stderr.trim() || errorMessage(err)).slice(0, 500)
    }
  }
}

/** jj reports success on stderr too; only what is left after that line is worth showing. */
function snapshotWarning(stderr: string): string | undefined {
  const lines = stderr.split('\n').filter((line) => line.trim() !== 'Snapshot complete.')
  return lines.join('\n').trim().slice(0, 1000) || undefined
}

function unverifiedState(
  classification: Exclude<CheckoutVcsClassification, { kind: 'verified-jj' }>
): JjWorkspaceState {
  return classification.kind === 'native-git'
    ? { kind: 'not-jj' }
    : { kind: 'unverified', reason: classification.reason }
}

/**
 * Classifies a checkout root and, for a verified jj workspace, reads jj's last snapshot. Never asks
 * jj to snapshot. It runs several jj processes, so it is for opening a view, not for polling.
 */
export function readJjWorkspaceState(
  checkoutPath: string,
  options: JjWorkspaceRequestOptions
): Promise<JjWorkspaceState> {
  const budget = requestBudget()
  const signal = combined(budget, options.signal)
  const exec = options.exec ?? jjExecFileAsync
  const work = async (): Promise<JjWorkspaceState> => {
    const classification = await classifyCheckoutVcs(checkoutPath, {
      gitExec: options.gitExec,
      signal,
      wslDistro: options.wslDistro,
      exec
    })
    if (classification.kind !== 'verified-jj') {
      return unverifiedState(classification)
    }
    const read = await readSnapshot(checkoutPath, exec, signal, undefined)
    return { kind: 'jj', workspaceName: classification.workspaceName, read }
  }
  return settleWithin(work(), budget, options.signal)
}

type QueuedRefresh = {
  /** Each caller's cancel signal, or null for one that cannot cancel. Read at check time, never cached. */
  callers: (AbortSignal | null)[]
  /** Each caller's write check; the shared write happens only if every one still allows it. */
  mayWrite: (() => boolean)[]
  /** Each caller's check that Orca still has the workspace it selected. */
  stillSelected: (() => Promise<boolean>)[]
  /** One deadline for the shared work, counted from when it was queued. */
  budget: AbortSignal
  work: Promise<JjRefreshResult>
  /** Settles once any `jj util snapshot` this refresh started has really exited. */
  childExited: Promise<void>
}

type RefreshSlot = { tail: Promise<unknown>; queued: QueuedRefresh | null; pending: number }

const refreshSlots = new Map<string, RefreshSlot>()

/**
 * Whether the shared Refresh may still go ahead: someone still waits, the host still allows jj
 * writes, and Orca still has the workspace each caller selected. Null means it may.
 */
async function refreshRefusal(
  queued: QueuedRefresh,
  abandoned: () => boolean
): Promise<JjRefreshResult | null> {
  const writesDisabled = (): boolean => !queued.mayWrite.every((mayWrite) => mayWrite())
  if (abandoned()) {
    throw createAbortError()
  }
  if (writesDisabled()) {
    return { kind: 'writes-disabled' }
  }
  const selected = await waitForPromiseWithSignal(
    Promise.all(queued.stillSelected.map((stillSelected) => stillSelected())),
    queued.budget
  )
  if (abandoned()) {
    throw createAbortError()
  }
  if (!selected.every(Boolean)) {
    return { kind: 'target-changed' }
  }
  // Asked again after the await: the host may have turned jj writes off meanwhile.
  return writesDisabled() ? { kind: 'writes-disabled' } : null
}

async function runRefresh(
  checkoutPath: string,
  options: JjRefreshOptions,
  queued: QueuedRefresh
): Promise<JjRefreshResult> {
  const exec = options.exec ?? jjExecFileAsync
  const signal = queued.budget
  // A refresh nobody is still waiting for must not write.
  const abandoned = (): boolean =>
    signal.aborted || queued.callers.every((caller) => caller?.aborted === true)
  // Checked before jj runs at all: even classifying can rebuild jj's index.
  const refusedEarly = await refreshRefusal(queued, abandoned)
  if (refusedEarly) {
    return refusedEarly
  }
  // Raced with the deadline so a stuck filesystem cannot hold this checkout's refreshes forever.
  const classification = await waitForPromiseWithSignal(
    classifyCheckoutVcs(checkoutPath, {
      gitExec: options.gitExec,
      signal,
      wslDistro: options.wslDistro,
      exec
    }),
    signal
  )
  if (abandoned()) {
    throw createAbortError()
  }
  if (classification.kind !== 'verified-jj') {
    return unverifiedState(classification)
  }
  const { workspaceName } = classification
  // Last point before the write, since classifying took time.
  const refused = await refreshRefusal(queued, abandoned)
  if (refused) {
    return refused
  }
  let refreshWarning: string | undefined
  try {
    // jj prints what it could not record (oversized or untracked files) on stderr and still succeeds.
    let exited: () => void = () => {}
    queued.childExited = new Promise((resolve) => {
      exited = resolve
    })
    const { stderr } = await exec(['util', 'snapshot'], {
      cwd: checkoutPath,
      signal,
      onChildTerminated: () => exited(),
      // If the process can't be proven gone, this checkout's next Refresh waits, until restart if need be.
      ownedPosixGroup: true
    })
    refreshWarning = snapshotWarning(stderr)
  } catch (err) {
    const { stderr } = extractExecError(err)
    const message = (stderr.trim() || errorMessage(err)).slice(0, 500)
    // Never retried: a snapshot that timed out may still have been recorded.
    return { kind: 'jj', workspaceName, read: { status: 'error', reason: 'read-failed', message } }
  }
  const read = await readSnapshot(checkoutPath, exec, signal, refreshWarning)
  return { kind: 'jj', workspaceName, read }
}

/**
 * For an explicit user refresh only: has jj record the files on disk, exactly as running a jj
 * command there would, then reads the result. It writes to the jj repo, so it must never run in the
 * background. Nothing is written unless the checkout is a verified jj workspace.
 *
 * Refreshes of one checkout run one at a time and at most one waits, shared by everyone who asks
 * meanwhile. A caller that gives up stops waiting; the write is skipped if nobody is left when its
 * turn comes, and is not interrupted once started. An agent's own jj commands may still interleave,
 * and the state returned is whatever operation is current afterwards.
 */
export function refreshJjWorkspace(
  checkoutPath: string,
  options: JjRefreshOptions
): Promise<JjRefreshResult> {
  if (options.signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  const slot = refreshSlots.get(checkoutPath) ?? {
    tail: Promise.resolve(),
    queued: null,
    pending: 0
  }
  refreshSlots.set(checkoutPath, slot)
  let queued = slot.queued
  if (!queued) {
    const created: QueuedRefresh = {
      callers: [],
      mayWrite: [],
      stillSelected: [],
      budget: requestBudget(),
      work: Promise.resolve({ kind: 'not-jj' }),
      childExited: Promise.resolve()
    }
    const start = (): Promise<JjRefreshResult> => {
      if (slot.queued === created) {
        slot.queued = null
      }
      return runRefresh(checkoutPath, options, created)
    }
    created.work = slot.tail.then(start, start)
    slot.queued = queued = created
    // The next refresh waits for the snapshot process itself, which a timeout does not end.
    slot.tail = created.work.catch(() => {}).then(() => created.childExited)
    slot.pending += 1
    void slot.tail.then(() => {
      slot.pending -= 1
      if (slot.pending === 0 && refreshSlots.get(checkoutPath) === slot) {
        refreshSlots.delete(checkoutPath)
      }
    })
  }
  queued.callers.push(options.signal ?? null)
  queued.mayWrite.push(options.mayWrite)
  if (options.stillSelected) {
    queued.stillSelected.push(options.stillSelected)
  }
  return settleWithin(queued.work, queued.budget, options.signal)
}
