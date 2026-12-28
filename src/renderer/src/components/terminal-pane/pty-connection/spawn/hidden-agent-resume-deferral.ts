import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { takeSleepingAgentWakeRequest } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import {
  holdPaneResumeUntilShown,
  releasePaneResumeHold
} from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import { runRequestedPaneWake } from './deferred-spawn-release'
import { pendingSpawnByPaneKey } from './pending-pane-spawn'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'
import type { PaneStartGate, PaneSessionBase } from '../pane-session-field-groups'
import type { HibernatedWakeTarget, HibernatedPaneWake } from '../lifecycle/hibernated-pane-wake'

export type HiddenAgentResumeDeferral = {
  hiddenAgentResumeReleased: boolean
  hiddenAgentResumeHeldTarget?: HibernatedWakeTarget | null
  hiddenAgentResumeHold?: () => boolean
  hiddenAgentResumeHoldKey?: string
}

export type DeferHiddenAgentResumeSession = PaneSessionBase &
  HiddenAgentResumeDeferral &
  HibernatedPaneWake &
  Pick<
    ConnectPanePtySession,
    | 'executionHostId'
    | 'wakeHibernatedAgentPane'
    | 'transportConnectInFlightSince'
    | 'pendingSpawnKey'
  >

/** Defer hidden restores through the hibernation wake until reveal; visible panes and explicit background wakes run immediately (#7145). */
export function deferHiddenAgentResume(
  session: DeferHiddenAgentResumeSession,
  startup: ColdRestoreAgentResumeStartup | null,
  wake?: () => Promise<string | null>
): boolean | 'requested' {
  const recordEntry = startup?.sleepingRecordEntry
  if (!recordEntry || session.disposed || session.hiddenAgentResumeReleased) {
    return false
  }
  const requested = takeSleepingAgentWakeRequest(recordEntry.record, false, session.executionHostId)
  if (requested) {
    // Why: later fallbacks in this same connect must not hold what the background wake released.
    session.hiddenAgentResumeReleased = true
    return requested === 'sweep' ? false : 'requested'
  }
  if (session.deps.isVisibleRef.current) {
    return false
  }
  // Only the deferred connect omits `wake`, after it has installed this one.
  const start: () => Promise<string | null> = wake ?? session.wakeHibernatedAgentPane!
  const target = {
    // Why the current id: the wake must drop if another flow binds a PTY first.
    ptyId: session.transport.getPtyId(),
    record: recordEntry.record,
    wake: (): Promise<string | null> => {
      if (startup?.resumeSource?.cancelled) {
        return Promise.resolve(null)
      }
      session.hiddenAgentResumeReleased = true
      return start().then((ptyId) => {
        // Why the transport: a held reattach resolves before it binds, and the hold must cover its fallback.
        if (
          session.transport.getPtyId() !== null &&
          session.hiddenAgentResumeHeldTarget === target
        ) {
          releaseHiddenAgentResumeHold(session)
        }
        return ptyId
      })
    }
  }
  session.hibernatedWakeTarget = target
  session.hiddenAgentResumeHeldTarget = target
  // Retain record ownership while armed, woken or connecting; cleared layout bindings alone would let activation launch a duplicate.
  session.hiddenAgentResumeHold ??= (): boolean =>
    !session.disposed &&
    session.hiddenAgentResumeHeldTarget !== null &&
    session.transport.getPtyId() === null &&
    (session.hibernatedWakeTarget === session.hiddenAgentResumeHeldTarget ||
      session.hibernatedWakeInFlightClaimKey !== null ||
      session.transportConnectInFlightSince !== null ||
      pendingSpawnByPaneKey.has(session.pendingSpawnKey))
  if (
    session.hiddenAgentResumeHoldKey &&
    session.hiddenAgentResumeHoldKey !== recordEntry.paneKey
  ) {
    releasePaneResumeHold(session.hiddenAgentResumeHoldKey, session.hiddenAgentResumeHold)
  }
  session.hiddenAgentResumeHoldKey = recordEntry.paneKey
  holdPaneResumeUntilShown(recordEntry.paneKey, session.hiddenAgentResumeHold)
  return true
}

/** Drops the pane's hold, at its wake or disposal; a later in-session sleep is not a held resume. */
export function releaseHiddenAgentResumeHold(session: HiddenAgentResumeDeferral): void {
  session.hiddenAgentResumeHeldTarget = null
  if (session.hiddenAgentResumeHold && session.hiddenAgentResumeHoldKey) {
    releasePaneResumeHold(session.hiddenAgentResumeHoldKey, session.hiddenAgentResumeHold)
  }
}

/** A pane whose process ended is asleep again: a background wake's release and any held resume are over. */
export function noteHiddenAgentResumePtyEnded(
  session: HiddenAgentResumeDeferral & Pick<ConnectPanePtySession, 'hibernatedWakeTarget'>
): void {
  session.hiddenAgentResumeReleased = false
  // Why: while the held wake is still armed nothing it started has run, so this exit is not its process.
  if (session.hibernatedWakeTarget !== session.hiddenAgentResumeHeldTarget) {
    releaseHiddenAgentResumeHold(session)
  }
}

export type HiddenAgentResumeDeferralSession = DeferredSessionReattachConnectSession &
  DeferHiddenAgentResumeSession &
  PaneStartGate &
  Pick<ConnectPanePtySession, 'deferredSpawn'>

/** Wait for reveal only when the host proves a hidden session gone; live and unverifiable sessions still reattach. */
export function startDeferredSessionReattachUnlessHiddenAgentResume(
  session: HiddenAgentResumeDeferralSession,
  sessionId: string
): void {
  const reattach = (): void => startDeferredSessionReattach(session, sessionId)
  if (
    // Why local only: hasPty answers for this machine's providers; a paired host's id reads unverifiable.
    isRemoteRuntimePtyId(sessionId) ||
    session.runtimeEnvironmentId ||
    session.deps.isVisibleRef.current ||
    typeof window.api.pty.hasPty !== 'function' ||
    !session.buildColdRestoreAgentResumeStartup()?.sleepingRecordEntry
  ) {
    reattach()
    return
  }
  const generation = session.transportStreamGeneration
  void Promise.resolve(window.api.pty.hasPty(sessionId))
    .catch(() => null)
    .then((isLive) => {
      if (
        session.disposed ||
        generation !== session.transportStreamGeneration ||
        session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport
      ) {
        return
      }
      // Why only false: a live or unverifiable session must attach, and only the host's "exited" may hold it.
      const deferred =
        isLive === false &&
        deferHiddenAgentResume(session, session.buildColdRestoreAgentResumeStartup(), () => {
          // Why: hidden, the gone session's reattach starts nothing, so a background wake resumes the agent itself.
          if (
            (!session.deps.isVisibleRef.current || session.requestedPaneWake) &&
            session.wakeHibernatedAgentPane
          ) {
            return session.wakeHibernatedAgentPane()
          }
          reattach()
          return Promise.resolve(sessionId)
        })
      if (deferred === 'requested' && session.wakeHibernatedAgentPane) {
        void runRequestedPaneWake(session, session.wakeHibernatedAgentPane)
      } else if (deferred !== true) {
        reattach()
      }
    })
}
