import { clearRuntimeEnvironmentCapabilityEvidence } from '../connections/runtime-environment-capability-evidence'
import {
  closeRemoteRuntimeRequestConnection,
  listCachedRuntimeEnvironmentIds
} from '../connections/runtime-environment-request-connections'
import {
  onRuntimeEnvironmentTransportCreated,
  provideRuntimeEnvironmentDialAdmission
} from '../connections/runtime-environment-transport-lifecycle'
import { retireRuntimeEnvironmentTransportGenerations } from '../connections/runtime-environment-transport-generation'
import { watchRuntimeEnvironmentRegistry } from './runtime-environment-preference'
import { readSavedRuntimeEnvironmentIds } from './runtime-environment-saved-ids'

type StepResult = Iterable<string> | void

export type RemovedRuntimeEnvironmentRetirementStep = {
  name: string
  /** Retires these removed servers; returns the ids it failed for. A throw fails every id. */
  run: (environmentIds: ReadonlySet<string>) => StepResult | Promise<StepResult>
}

type RemovedRuntimeEnvironmentRetirement = {
  /** Ids holding any transport, so a server added, used and removed between two reads is caught. */
  listHeldIds: () => Iterable<string>
  steps: readonly RemovedRuntimeEnvironmentRetirementStep[]
}

/** What a host adds to the sockets every host holds: desktop streams, relays and browser leases. */
export type RemovedRuntimeEnvironmentHostRetirement = Partial<RemovedRuntimeEnvironmentRetirement>

const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000

/** Runs `retire` for each id on its own, so one failure neither skips the rest nor hides itself. */
function retireEach(
  environmentIds: ReadonlySet<string>,
  retire: (environmentId: string) => void
): string[] {
  const failed: string[] = []
  for (const environmentId of environmentIds) {
    try {
      retire(environmentId)
    } catch (error) {
      failed.push(environmentId)
      console.warn('[runtime-environments] removed server retirement failed:', {
        environmentId,
        error
      })
    }
  }
  return failed
}

/** Retires every transport of a server the saved registry stops listing, whoever removed it
 *  (Settings, `orca environment rm`, a script), on desktop, headless serve and orcad alike.
 *  Failed steps are retried until they succeed; registry reads go through the store worker. */
export function watchRemovedRuntimeEnvironments(
  userDataPath: string,
  host: RemovedRuntimeEnvironmentHostRetirement = {}
): () => void {
  return watchRegistryRemovals(userDataPath, {
    listHeldIds: () => [...listCachedRuntimeEnvironmentIds(), ...(host.listHeldIds?.() ?? [])],
    // Sockets go first: closing them is what stops a removed server from being redialed.
    steps: [
      {
        name: 'sockets',
        run: (environmentIds) => retireEach(environmentIds, closeRemoteRuntimeRequestConnection)
      },
      { name: 'generation', run: retireRuntimeEnvironmentTransportGenerations },
      ...(host.steps ?? []),
      {
        name: 'capability-evidence',
        run: (environmentIds) =>
          retireEach(environmentIds, clearRuntimeEnvironmentCapabilityEvidence)
      }
    ]
  })
}

function watchRegistryRemovals(
  userDataPath: string,
  retirement: RemovedRuntimeEnvironmentRetirement
): () => void {
  // The last read that proved which servers are saved; null until one does.
  let snapshot: ReadonlySet<string> | null = null
  // Registry writes seen, and the last one a finished read began after: they differ while a write
  // is still unread.
  let changeSeq = 1
  let provenChangeSeq = 0
  // Per step, the removed servers it has not yet retired.
  const obligations = new Map<string, Set<string>>()
  // Asynchronous steps still running: backoff resets only once they settle too.
  let unsettledSteps = 0
  // Dial admissions waiting for a read that begins after they asked, and those the read in
  // flight will answer.
  let admissions: ((saved: ReadonlySet<string> | null) => void)[] = []
  let answering: typeof admissions = []
  let running = false
  let rerun = false
  let disposed = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryMs = FIRST_RETRY_MS

  const owe = (step: string, environmentIds: Iterable<string>, error?: unknown): void => {
    const owed = [...environmentIds]
    if (disposed || owed.length === 0) {
      return
    }
    if (error !== undefined) {
      console.warn('[runtime-environments] removed server retirement failed:', {
        step,
        environmentIds: owed,
        error
      })
    }
    let pending = obligations.get(step)
    if (!pending) {
      pending = new Set()
      obligations.set(step, pending)
    }
    for (const environmentId of owed) {
      pending.add(environmentId)
    }
    scheduleRetry()
  }

  const scheduleRetry = (): void => {
    if (retryTimer || disposed) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
      requestReconcile()
    }, retryMs)
    retryTimer.unref?.()
  }

  // Backoff starts over only when nothing is owed and no step is still running.
  const settleBackoff = (): void => {
    if (obligations.size > 0 || unsettledSteps > 0) {
      return
    }
    retryMs = FIRST_RETRY_MS
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  const runStep = (
    step: RemovedRuntimeEnvironmentRetirementStep,
    environmentIds: ReadonlySet<string>
  ): void => {
    let result: StepResult | Promise<StepResult>
    try {
      result = step.run(environmentIds)
    } catch (error) {
      owe(step.name, environmentIds, error)
      return
    }
    if (!(result instanceof Promise)) {
      owe(step.name, result ?? [])
      return
    }
    unsettledSteps += 1
    // The retry re-reads the registry before acting, so recording a late failure is always safe.
    void result
      .then(
        (failed) => owe(step.name, failed ?? []),
        (error: unknown) => owe(step.name, environmentIds, error)
      )
      .finally(() => {
        unsettledSteps -= 1
        settleBackoff()
      })
  }

  // Runs in the same continuation as the read. For a write by this process (e.g. a WSL distro
  // re-added under its id) the store client orders reads after writes it already submitted, and an
  // idle cached read that sees a write arrive during its lstat is re-read behind it; so such a
  // re-add cannot open transports that this retirement then closes. A write by another process is
  // ordered only by its watch event: any socket its server opens afterwards asks for a fresh read
  // (creation note and dial admission) before it can redial.
  const retireRemoved = (saved: ReadonlySet<string> | null): void => {
    if (!saved) {
      // Fail closed: an inconclusive read retires nothing, but is read again (bounded backoff)
      // while anything held could still be a removed server redialing, even with no later write.
      const held = retirement.listHeldIds()[Symbol.iterator]()
      if (obligations.size > 0 || unsettledSteps > 0 || !held.next().done) {
        scheduleRetry()
      }
      return
    }
    const removed = new Set<string>()
    for (const environmentId of [...(snapshot ?? []), ...retirement.listHeldIds()]) {
      if (!saved.has(environmentId)) {
        removed.add(environmentId)
      }
    }
    snapshot = saved
    const owed = new Map(obligations)
    obligations.clear()
    for (const step of retirement.steps) {
      const environmentIds = new Set(removed)
      for (const environmentId of owed.get(step.name) ?? []) {
        // A server saved again (e.g. a re-added WSL distro keeps its id) is never touched.
        if (!saved.has(environmentId)) {
          environmentIds.add(environmentId)
        }
      }
      if (environmentIds.size > 0) {
        runStep(step, environmentIds)
      }
    }
    settleBackoff()
  }

  // One read in flight; anything asking meanwhile gets exactly one more pass after it.
  const requestReconcile = (): void => {
    if (disposed) {
      return
    }
    if (running) {
      rerun = true
      return
    }
    running = true
    void (async () => {
      try {
        do {
          rerun = false
          const passChangeSeq = changeSeq
          answering = admissions
          admissions = []
          const saved = await readSavedRuntimeEnvironmentIds(userDataPath)
          if (disposed) {
            return
          }
          if (saved) {
            provenChangeSeq = passChangeSeq
          }
          retireRemoved(saved)
          answering.forEach((answer) => answer(saved))
          answering = []
        } while (rerun)
      } catch (error) {
        console.warn('[runtime-environments] removed server reconcile failed:', error)
      } finally {
        running = false
        // A failed pass proves nothing: its waiting dials go ahead, as before the watch.
        answering.splice(0).forEach((answer) => answer(null))
      }
    })()
  }

  const admit = (environmentId: string, redial: boolean): Promise<boolean> => {
    if (disposed) {
      return Promise.resolve(true)
    }
    // A first dial of a server the last read proved saved, with no write since, needs no read.
    if (!redial && provenChangeSeq === changeSeq && snapshot?.has(environmentId)) {
      return Promise.resolve(true)
    }
    return new Promise<boolean>((resolve) => {
      admissions.push((saved) => resolve(saved === null || saved.has(environmentId)))
      requestReconcile()
    })
  }

  const stopAdmission = provideRuntimeEnvironmentDialAdmission(admit)
  const stopCreationWatch = onRuntimeEnvironmentTransportCreated(requestReconcile)
  const stopRegistryWatch = watchRuntimeEnvironmentRegistry(
    userDataPath,
    () => {
      changeSeq += 1
      requestReconcile()
    },
    'Removed server connections'
  )
  requestReconcile()
  return () => {
    disposed = true
    stopAdmission()
    stopCreationWatch()
    stopRegistryWatch()
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    obligations.clear()
    // Nothing answers them once disposed: every waiting dial goes ahead.
    ;[...answering.splice(0), ...admissions.splice(0)].forEach((answer) => answer(null))
  }
}
