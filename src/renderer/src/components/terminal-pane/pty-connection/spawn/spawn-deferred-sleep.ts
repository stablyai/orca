import {
  isColdRestoreStartup,
  paneResumeRecord,
  sweptRecordInPane
} from '../startup/pane-resume-record'
import { retireSleepRecordInMain } from '@/lib/agent-session/resume/sleep-record-retirement'
import { recordPaneSleepThroughLayoutOwner } from '@/store/terminals/sleep/terminal-sleep-layout-owner'
import type { RetainedWake } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { releaseDeferredCwdFence, runRequestedPaneWake } from './deferred-spawn-release'
import { skipPaneResumeOwnedElsewhere } from '../startup/pane-resume-owned-elsewhere'
import { isMainResumedSleepPaneCurrent, mainResumedSleepPane } from './main-resumed-sleep-pane'
import { useAppStore } from '@/store/index'
import type { SpawnDeferralReason } from '../../../../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
  clearPaneSpawnDeferral,
  getPaneSpawnDeferral,
  setPaneSpawnDeferral
} from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import {
  cancelDeferredRestoreRetry,
  queueDeferredRestoreRetry
} from '@/components/terminal-pane/session-restore/spawn-deferral/pane-spawn-deferral-drain'
import {
  canResumeHostAutomaticRestores,
  resumeHostAutomaticRestores
} from '@/runtime/hosts/connections/resume-host-automatic-restores'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { MainPaneStartThenAttachSession } from './main-pane-start-request-session'
import {
  releaseHiddenAgentResumeHold,
  type HiddenAgentResumeDeferral
} from './hidden-agent-resume-deferral'
import { startPaneThroughMainThenAttach } from './main-pane-start-request'
import type { FreshSpawnOptions, PendingStartupCommand } from '../startup/fresh-spawn-types'

type DeferredSpawn = {
  reason: SpawnDeferralReason
  request?: RetainedWake
  startupOverride: PendingStartupCommand | null | undefined
  options: FreshSpawnOptions
  /** Preserves dead-session reattach identity and WSL restore args across deferral retries. */
  retry?: () => Promise<string | null>
}

/** Adds "Resume automatic restores" once the pane's host proves it can clear the pause. */
function offerHostResume(
  session: Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'cacheKey'>,
  deferral: { reason: SpawnDeferralReason; resume: () => void }
): void {
  const environmentId: string | null = session.runtimeEnvironmentId ?? null
  void canResumeHostAutomaticRestores(environmentId).then((preview) => {
    if (!preview || getPaneSpawnDeferral(session.cacheKey)?.resume !== deferral.resume) {
      return
    }
    setPaneSpawnDeferral(session.cacheKey, {
      ...deferral,
      resumeAutomaticRestores: () => {
        void resumeHostAutomaticRestores(environmentId, preview)
          .catch((error: unknown) => {
            console.warn('[terminal] could not resume automatic restores', error)
          })
          // Why either way: the user asked for this pane, which resumes as their own even if paused.
          .finally(() => deferral.resume())
      }
    })
  })
}

export type SpawnDeferredSleep = {
  requestedPaneWake: RetainedWake | null
  pendingSpawnDeferral: SpawnDeferralReason | null
  deferredSpawn: DeferredSpawn | null
  keepUnrunResumeHandle: (startupOverride: PendingStartupCommand | null | undefined) => void
  enterSpawnDeferredSleep: (
    reason: SpawnDeferralReason,
    startupOverride: PendingStartupCommand | null | undefined,
    options: FreshSpawnOptions,
    requestedUserResume: boolean,
    retry?: () => Promise<string | null>
  ) => void
  resumeDeferredSpawn: () => Promise<string | null>
  resumeDeferredSpawnOnReveal: () => void
  disposeSpawnDeferral: () => void
}

type SpawnDeferredSleepSession = MainPaneStartThenAttachSession &
  SpawnDeferredSleep &
  HiddenAgentResumeDeferral &
  Pick<ConnectPanePtySession, 'spawnColdRestoreAgentResume' | 'tabGeneration'>

/** A restore the host kept asleep: the pane shows a sleeping overlay and retries when opened. */
export function installSpawnDeferredSleep(session: SpawnDeferredSleepSession): void {
  session.requestedPaneWake = null
  // Set by the transport for the spawn in flight; read when that spawn settles without a PTY.
  session.pendingSpawnDeferral = null
  session.deferredSpawn = null

  /** Keeps the resume handle of a restore the host did not run, so a later restore tries again. */
  session.keepUnrunResumeHandle = (
    startupOverride: PendingStartupCommand | null | undefined
  ): void => {
    const captured = startupOverride?.resumeSource?.record
    const swept = captured ? undefined : session.paneStartup?.resumeSource?.record
    const moved = swept && sweptRecordInPane(session, swept)
    const record = captured ?? moved ?? paneResumeRecord(session, startupOverride)
    if (record && !useAppStore.getState().sleepingAgentSessionsByPaneKey[record.paneKey]) {
      // Why left after a later resume: the next quit capture replaces it, and a pane with a live PTY owns it.
      useAppStore.getState().rememberSleepingAgentSession(record)
    }
    if (swept && moved) {
      // Main drops the old copy only once it holds the one under this pane.
      recordPaneSleepThroughLayoutOwner(
        useAppStore.getState(),
        moved.worktreeId,
        { [moved.paneKey]: moved },
        true,
        (result) => {
          if (result.slept?.includes(moved.paneKey)) {
            retireSleepRecordInMain(swept)
          }
        }
      )
    }
  }

  session.enterSpawnDeferredSleep = (
    reason: SpawnDeferralReason,
    startupOverride: PendingStartupCommand | null | undefined,
    options: FreshSpawnOptions,
    requestedUserResume: boolean,
    retry?: () => Promise<string | null>
  ): void => {
    releaseDeferredCwdFence(session)
    session.keepUnrunResumeHandle(startupOverride)
    session.deferredSpawn?.request?.release()
    session.deferredSpawn = {
      reason,
      startupOverride,
      options,
      request: session.requestedPaneWake ?? undefined,
      ...(retry ? { retry } : {})
    }
    const deferral = { reason, resume: () => void session.resumeDeferredSpawn() }
    setPaneSpawnDeferral(session.cacheKey, deferral)
    if (reason === 'paused') {
      // Why no background retry: a crash pause is cleared by the user, not by waiting.
      offerHostResume(session, deferral)
    } else {
      queueDeferredRestoreRetry(
        session.cacheKey,
        session.runtimeEnvironmentId ?? null,
        async () => (await session.resumeDeferredSpawn().catch(() => null)) !== null
      )
    }
    session.settlePaneAttachAttempt?.('failed')
    if (!requestedUserResume) {
      // Why: a pane opened (on desktop or mobile) while its automatic restore was in flight retries as user-resume.
      queueMicrotask(() => session.resumeDeferredSpawnOnReveal())
    }
  }

  const resumeDeferred = (): Promise<string | null> => {
    const deferred: DeferredSpawn | null = session.deferredSpawn
    if (!deferred || session.disposed || session.transport.getPtyId()) {
      return Promise.resolve(null)
    }
    session.deferredSpawn?.request?.release()
    session.deferredSpawn = null
    cancelDeferredRestoreRetry(session.cacheKey)
    if (skipPaneResumeOwnedElsewhere(session, deferred.startupOverride)) {
      clearPaneSpawnDeferral(session.cacheKey)
      return Promise.resolve(null)
    }
    // Retain session ownership until PTY binding so activation cannot resume it in another tab mid-spawn.
    const resuming = { reason: deferred.reason, resume: () => {}, resuming: true as const }
    setPaneSpawnDeferral(session.cacheKey, resuming)
    const settle = (): void => {
      if (getPaneSpawnDeferral(session.cacheKey) === resuming) {
        clearPaneSpawnDeferral(session.cacheKey)
      }
    }
    // Rebuild fresh-spawn cold-restore startup so a newer mail-wake launchToken replaces any pre-deferral token; deferred.retry rebuilds its own plan.
    const startup = deferred.retry
      ? deferred.startupOverride
      : isColdRestoreStartup(deferred.startupOverride)
        ? (session.buildColdRestoreAgentResumeStartup() ?? deferred.startupOverride)
        : deferred.startupOverride
    const mainStartup =
      isColdRestoreStartup(startup) && mainResumedSleepPane(session, startup) ? startup : null
    const generation = session.transportStreamGeneration
    const visibleAtDispatch = session.deps.isVisibleRef.current === true
    const spawned: Promise<string | null> = mainStartup
      ? session.spawnColdRestoreAgentResume(
          mainStartup,
          deferred.options,
          !visibleAtDispatch && !session.requestedPaneWake
        )
      : deferred.retry
        ? deferred.retry()
        : startPaneThroughMainThenAttach(session, () =>
            session.startFreshSpawn(startup, deferred.options)
          )
    return spawned.then(
      (ptyId: string | null) => {
        settle()
        return ptyId
      },
      (error: unknown) => {
        if (!mainStartup) {
          settle()
          throw error
        }
        if (
          getPaneSpawnDeferral(session.cacheKey) === resuming &&
          session.deferredSpawn === null &&
          !session.transport.getPtyId() &&
          isMainResumedSleepPaneCurrent(session, mainStartup, generation)
        ) {
          session.enterSpawnDeferredSleep(
            deferred.reason,
            mainStartup,
            deferred.options,
            visibleAtDispatch
          )
        }
        settle()
        return null
      }
    )
  }

  session.resumeDeferredSpawn = (): Promise<string | null> => {
    const requested = session.deferredSpawn?.request?.current()
    return requested &&
      requested === session.getSleepingRecordForPane(useAppStore.getState())?.record
      ? runRequestedPaneWake(session, resumeDeferred)
      : resumeDeferred()
  }

  session.resumeDeferredSpawnOnReveal = (): void => {
    if (session.deferredSpawn && session.deps.isVisibleRef.current) {
      void session.resumeDeferredSpawn()
    }
  }

  session.disposeSpawnDeferral = (): void => {
    session.deferredSpawn?.request?.release('retry')
    session.deferredSpawn = null
    cancelDeferredRestoreRetry(session.cacheKey)
    clearPaneSpawnDeferral(session.cacheKey)
    releaseHiddenAgentResumeHold(session)
  }
}
