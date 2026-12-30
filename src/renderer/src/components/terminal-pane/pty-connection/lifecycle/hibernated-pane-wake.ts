import * as wakes from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import { useAppStore } from '@/store'
import { parseLegacyNumericPaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { isWorkspaceSleepRecord } from '../../../../../../shared/workspace/lifecycle/workspace-sleep'
import { getProviderSessionClaimKey } from '../../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { agentTurnEndedUncleanly } from '../../../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { runRequestedPaneWake } from '../spawn/deferred-spawn-release'
import { pendingSpawnByPaneKey } from '../spawn/pending-pane-spawn'
import {
  releaseHiddenAgentResumeHold,
  type HiddenAgentResumeDeferral
} from '../spawn/hidden-agent-resume-deferral'
import { mainStartsPane } from '../spawn/main-starts-pane'
import {
  attachExistingLivePanePty,
  type ExistingLivePtySession
} from '../reattach/deferred-session-reattach-choice'
import { startDeferredSessionReattach } from '../reattach/deferred-session-reattach-connect'
import {
  installPaneAgentCompletion,
  type PaneAgentCompletionSession
} from '../agent-identity/pane-agent-completion'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { DeferredSessionReattachConnectSession } from '../reattach/deferred-session-reattach-connect-session'
import type { PaneStartGate, PaneSessionBase } from '../pane-session-field-groups'

// Why live+done arms too: kept from #16308's wake-sweep widening; hibernation itself only writes worktree-sleep notes.
export function noteArmsHibernatedPaneWake(record: SleepingAgentSessionRecord): boolean {
  return (
    record.state === 'done' &&
    record.origin !== 'quit' &&
    !(record.origin === 'live' && agentTurnEndedUncleanly(record))
  )
}

/** A pane's own Agent Sleep record: a targeted wake resumes it. Workspace Sleep waits for its tab. */
export function resumesSleptAgentRecord(record: SleepingAgentSessionRecord): boolean {
  return record.origin === 'worktree-sleep' && !isWorkspaceSleepRecord(record)
}

const tabLivePtySetCache = new WeakMap<readonly string[], ReadonlySet<string>>()

function tabLivePtyIdsHas(tabLivePtyIds: readonly string[], ptyId: string): boolean {
  if (tabLivePtyIds.length === 0) {
    return false
  }
  let set = tabLivePtySetCache.get(tabLivePtyIds)
  if (!set) {
    set = new Set(tabLivePtyIds)
    tabLivePtySetCache.set(tabLivePtyIds, set)
  }
  return set.has(ptyId)
}

function isRemoteAttachOrRecoveryActive(
  session: Pick<ConnectPanePtySession, 'transport'>
): boolean {
  if (session.transport.ownsRecovery?.() === true) {
    return true
  }
  const phase = session.transport.getRecoveryState?.().phase
  return phase === 'connecting' || phase === 'recovering' || phase === 'backoff'
}

export type HibernatedWakeTarget = {
  ptyId: string | null
  record: SleepingAgentSessionRecord
  wake?: () => Promise<string | null>
}

export type HibernatedPaneWake = {
  hibernatedWakeInFlightClaimKey: string | null
  consumeHibernatedAgentWake: (claimed?: Set<string>, requested?: boolean) => string | null
  hibernatedWakeTarget: HibernatedWakeTarget | null
  pendingHibernatedWakeTarget: HibernatedWakeTarget | null
}

type HibernatedPaneWakeSession = Pick<ConnectPanePtySession, 'wokenFromSleep'> &
  DeferredSessionReattachConnectSession &
  PaneAgentCompletionSession &
  ArmedPaneWakeSession &
  HiddenAgentResumeDeferral &
  ExistingLivePtySession

export function installHibernatedPaneWake(session: HibernatedPaneWakeSession): void {
  // The slept terminal's exit ended the pane's tracker for good; a rebuilt pane still has a live one.
  const prepareWake = (): void => {
    session.wokenFromSleep = true
    session.agentCompletionCoordinator.dispose()
    installPaneAgentCompletion(session)
  }
  // Suppressed hidden hibernation exits still owe a wake; retain the exact PTY/record so a later session cannot be adopted.
  session.hibernatedWakeTarget = null
  session.wakeHibernatedAgentPane = null
  // Latch mobile wakes between record write and kill-exit arming; mobile never reveals the desktop to retry the lost edge.
  session.pendingHibernatedWakeTarget = null
  // Claim the provider session throughout async replacement spawn so repeated mobile activation cannot duplicate resume.
  session.hibernatedWakeInFlightClaimKey = null
  // Share guarded wake consumption between reveal and arm-time visibility checks so a reveal racing kill resumes exactly once.
  session.consumeHibernatedAgentWake = (
    claimedProviderSessions?: Set<string>,
    requested = false
  ): string | null => {
    const target = session.hibernatedWakeTarget
    if (!target || session.disposed) {
      return null
    }
    if (session.deps.paneTransportsRef.current.get(session.pane.id) !== session.transport) {
      return null
    }
    const state = useAppStore.getState()
    const currentRecord = session.getSleepingRecordForPane(state)?.record
    const claimKey = getProviderSessionClaimKey(currentRecord ?? target.record)
    const sleepRecordGone = !currentRecord || claimKey !== getProviderSessionClaimKey(target.record)
    const layoutPtyId =
      state.terminalLayoutsByTabId[session.deps.tabId]?.ptyIdsByLeafId?.[session.pane.leafId] ??
      null
    const listedLive =
      layoutPtyId !== null &&
      tabLivePtyIdsHas(state.ptyIdsByTabId[session.deps.tabId] ?? [], layoutPtyId)
    // The terminal main woke may have ended or replaced the slept conversation; its binding still names it.
    const mainRanPaneSince =
      sleepRecordGone &&
      mainStartsPane(session) &&
      !state.terminalPaneStartsByPaneKey[session.cacheKey]
    // Main may have already woken this pane for mobile: attach first, never resume a second agent.
    if (!session.transport.isConnected() && layoutPtyId && (listedLive || mainRanPaneSince)) {
      if (claimedProviderSessions?.has(claimKey)) {
        return null
      }
      claimedProviderSessions?.add(claimKey)
      session.hibernatedWakeTarget = null
      session.pendingHibernatedWakeTarget = null
      releaseHiddenAgentResumeHold(session)
      session.hiddenAgentResumeReleased = true
      if (!isRemoteAttachOrRecoveryActive(session)) {
        prepareWake()
        if (isRemoteRuntimePtyId(layoutPtyId)) {
          attachExistingLivePanePty(session, layoutPtyId, true)
        } else {
          // Launch lists saved ids before their terminals are proven live, so a gone one still starts.
          startDeferredSessionReattach(session, layoutPtyId, {
            afterMainStart: true,
            ...(listedLive ? { startIfGone: true } : {})
          })
        }
      }
      return claimKey
    }
    // Why claim keys: a held pane can wait a whole session, and a re-capture of the same session must not strand it.
    if (sleepRecordGone) {
      session.hibernatedWakeTarget = null
      session.pendingHibernatedWakeTarget = null
      return null
    }
    const currentPtyId = session.transport.getPtyId()
    // Null or the old PTY means no replacement; a different bound ID proves another flow already owns the pane.
    if (currentPtyId !== null && currentPtyId !== target.ptyId) {
      session.hibernatedWakeTarget = null
      session.pendingHibernatedWakeTarget = null
      return null
    }
    if (!session.wakeHibernatedAgentPane) {
      return null
    }
    if (claimedProviderSessions?.has(claimKey)) {
      return null
    }
    // Claim synchronously before spawn because one wake visits multiple aliases of the same provider session.
    claimedProviderSessions?.add(claimKey)
    const host = session.executionHostId
    const explicit = wakes.takeSleepingAgentWakeRequest(currentRecord, true, host)
    session.hibernatedWakeTarget = null
    session.pendingHibernatedWakeTarget = null
    session.hibernatedWakeInFlightClaimKey = claimKey
    prepareWake()
    // Reveal must resume the recorded session or fresh shell behind the otherwise frozen frame.
    const wake: () => Promise<string | null> = target.wake ?? session.wakeHibernatedAgentPane
    void (explicit || requested ? runRequestedPaneWake(session, wake) : wake())
      .then((spawnedPtyId) => {
        if (!spawnedPtyId && !session.deferredSpawn) {
          // On transient spawn failure (not host deferral), re-arm the exact retained record so later wakes can retry.
          session.hibernatedWakeTarget = target
        }
      })
      .finally(() => {
        if (session.hibernatedWakeInFlightClaimKey === claimKey) {
          session.hibernatedWakeInFlightClaimKey = null
        }
      })
    return claimKey
  }
}

type WakePaneKeySession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'hibernatedWakeTarget' | 'getSleepingRecordForPane'>

function wakePaneKeyMatchesSession(
  session: WakePaneKeySession,
  paneKey: string,
  state?: ReturnType<typeof useAppStore.getState>
): boolean {
  if (paneKey === session.cacheKey) {
    return true
  }
  const directNumeric = paneKey === `${session.deps.tabId}:${session.pane.id}`
  const singlePaneFallback =
    !directNumeric &&
    parseLegacyNumericPaneKey(paneKey)?.tabId === session.deps.tabId &&
    session.deps.paneTransportsRef.current.size === 1
  if (!directNumeric && !singlePaneFallback) {
    return false
  }
  const currentState = state ?? useAppStore.getState()
  const requestedRecord = currentState.sleepingAgentSessionsByPaneKey[paneKey]
  if (!requestedRecord) {
    return directNumeric
  }
  const paneRecord =
    session.hibernatedWakeTarget?.record ?? session.getSleepingRecordForPane(currentState)?.record
  return (
    paneRecord !== undefined &&
    getProviderSessionClaimKey(paneRecord) === getProviderSessionClaimKey(requestedRecord)
  )
}

type ArmedPaneWakeSession = WakePaneKeySession &
  HibernatedPaneWake &
  PaneStartGate &
  Pick<
    ConnectPanePtySession,
    | 'pendingSpawnKey'
    | 'deferredSpawn'
    | 'hiddenAgentResumeReleased'
    | 'resumeDeferredSpawn'
    | 'wakeHibernatedAgentPane'
    | 'startFreshSpawn'
  >

/** Mobile and targeted wakes reach a pane hidden on the desktop: consume only a hibernation wake, never size or foreground reads. */
export function wakeHibernatedPaneIfArmed(
  session: ArmedPaneWakeSession,
  claimedProviderSessions?: Set<string>,
  paneKey?: string,
  skipDeferredRetry?: boolean
): string | null {
  if (paneKey && !wakePaneKeyMatchesSession(session, paneKey)) {
    return null
  }
  if (session.hibernatedWakeInFlightClaimKey) {
    if (claimedProviderSessions?.has(session.hibernatedWakeInFlightClaimKey)) {
      return null
    }
    claimedProviderSessions?.add(session.hibernatedWakeInFlightClaimKey)
    return session.hibernatedWakeInFlightClaimKey
  }
  const hadArmedTarget = session.hibernatedWakeTarget !== null
  const consumedClaimKey = session.consumeHibernatedAgentWake(
    claimedProviderSessions,
    !skipDeferredRetry
  )
  if (consumedClaimKey) {
    return consumedClaimKey
  }
  // A rejected armed target (identity mismatch or already claimed) is terminal for this wake.
  if (hadArmedTarget) {
    return null
  }
  // Latch mid-kill mobile wakes only for the exact suppressed PTY, never unrelated stale/manual records.
  const state = useAppStore.getState()
  const recordEntry = session.getSleepingRecordForPane(state)
  const currentPtyId = session.transport.getPtyId()
  // A wake aimed at this mounted pane resumes it from its slept-agent record, whatever armed it:
  // a remount or an earlier wake leaves no exit-time target, and no mount will come.
  if (
    paneKey &&
    wakePaneKeyMatchesSession(session, paneKey, state) &&
    recordEntry &&
    !isWorkspaceSleepRecord(recordEntry.record) &&
    !session.disposed &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport
  ) {
    const claimKey = getProviderSessionClaimKey(recordEntry.record)
    const inFlight =
      pendingSpawnByPaneKey.has(session.pendingSpawnKey) || isRemoteAttachOrRecoveryActive(session)
    const deferred = session.deferredSpawn !== null && !session.transport.isConnected()
    // Join an in-flight spawn/remote-attach without duplicating it; retry a deferred pane only for targeted wakes.
    if (inFlight || deferred) {
      if (claimedProviderSessions?.has(claimKey)) {
        return null
      }
      claimedProviderSessions?.add(claimKey)
      if (inFlight) {
        session.hiddenAgentResumeReleased = true
      } else if (!skipDeferredRetry) {
        session.hiddenAgentResumeReleased = true
        void runRequestedPaneWake(session, session.resumeDeferredSpawn)
      }
      return claimKey
    }
    if (
      resumesSleptAgentRecord(recordEntry.record) &&
      !session.transport.isConnected() &&
      session.wakeHibernatedAgentPane &&
      session.hibernatedWakeTarget === null
    ) {
      session.hibernatedWakeTarget = { ptyId: currentPtyId ?? '', record: recordEntry.record }
      return session.consumeHibernatedAgentWake(claimedProviderSessions, !skipDeferredRetry)
    }
  }
  if (
    recordEntry &&
    noteArmsHibernatedPaneWake(recordEntry.record) &&
    currentPtyId !== null &&
    state.suppressedPtyExitIds[currentPtyId] === true &&
    !session.disposed &&
    session.hibernatedWakeTarget === null &&
    session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport &&
    session.transport.getPtyId() === currentPtyId
  ) {
    const claimKey = getProviderSessionClaimKey(recordEntry.record)
    if (claimedProviderSessions?.has(claimKey)) {
      return null
    }
    claimedProviderSessions?.add(claimKey)
    // A delete can start and fail before the suppressed PTY exit arrives.
    if (!skipDeferredRetry) {
      wakes.requestPaneWake(recordEntry.record, recordEntry.paneKey, session.executionHostId)
    }
    session.pendingHibernatedWakeTarget = { ptyId: currentPtyId, record: recordEntry.record }
    return claimKey
  }
  return null
}
