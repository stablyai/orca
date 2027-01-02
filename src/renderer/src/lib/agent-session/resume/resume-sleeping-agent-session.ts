import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import { useAppStore } from '@/store/index'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '#shared/workspace/lifecycle/workspace-sleep'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import {
  isStrandedWorkspaceSleepRecord,
  recordPaneIsOwnedByPreservedPane,
  sleepingRecordTabIsGone,
  stablePaneHasLivePty
} from './sleeping-agent-pane-ownership'
import { isPaneSpawnDeferred } from './pane-spawn-deferral-registry'
import {
  isInvalidWorktreeActivationRecord,
  settleSweptRecord,
  sweepTreatsAsFinished
} from './swept-sleep-record-settlement'
import { recordTabWasClosed } from './sleeping-agent-wake-requests'
import { launchSleepingAgentSession } from './sleeping-agent-session-launch'
import type { ResumeSleepingAgentSessionsOptions } from './sleeping-agent-session-launch'
import {
  findUnhydratedHostMirrorForPane,
  isHostMirroredSleepingRecord
} from './host-mirrored-pane-liveness'
import type { UnhydratedHostMirror } from './host-mirrored-pane-liveness'
import { parkUntilHostMirrorHandleLands } from './host-mirror-handle-gap-wait'
import { getClaimRepresentativeRecords } from './sleeping-record-claim-representative'
import {
  sleepingRecordHostAllowsSessionClaim,
  sleepingRecordNamesAnotherExecutionHost
} from './sleeping-record-execution-host-scope'
import { resolveWorkspaceTerminalHostAuthority } from '../../workspace/ownership/workspace-terminal-host-authority'
import { parkUntilHostSessionMirrorHydrates } from '@/runtime/web-session-tabs-sync/hydration/host-session-mirror-hydration'

function clearPassiveCompletedRecordsForClaimKey(
  records: readonly SleepingAgentSessionRecord[],
  claimKey: string,
  keepPaneKey: string
): void {
  const state = useAppStore.getState()
  for (const record of records) {
    if (record.paneKey === keepPaneKey || !sweepTreatsAsFinished(record)) {
      continue
    }
    if (getProviderSessionClaimKey(record) === claimKey) {
      state.clearSleepingAgentSession(record.paneKey)
    }
  }
}

function getCurrentPaneOwnedClaimKeys(records: readonly SleepingAgentSessionRecord[]): Set<string> {
  const state = useAppStore.getState()
  const keys = new Set<string>()
  for (const record of records) {
    if (
      state.sleepingAgentSessionsByPaneKey[record.paneKey] !== record ||
      isInvalidWorktreeActivationRecord(record) ||
      sweepTreatsAsFinished(record)
    ) {
      continue
    }
    if (recordPaneIsOwnedByPreservedPane(record, state)) {
      keys.add(getProviderSessionClaimKey(record))
    }
  }
  return keys
}

function getAgentStatusTabId(entry: {
  paneKey: string
  tabId?: string | undefined
}): string | null {
  if (entry.tabId) {
    return entry.tabId
  }
  const separatorIndex = entry.paneKey.indexOf(':')
  return separatorIndex === -1 ? null : entry.paneKey.slice(0, separatorIndex)
}

function resumeClaimDisposition(
  record: SleepingAgentSessionRecord,
  state: ReturnType<typeof useAppStore.getState>,
  samePaneOwnsRecovery: boolean
): 'retain' | 'settle' | null {
  const worktreeTabIds = new Set(
    (state.tabsByWorktree[record.worktreeId] ?? []).map((tab) => tab.id)
  )
  for (const entry of Array.from(state.agentStatusByPaneKey.values())) {
    // Why: only an owned pane needs its record; hidden/live panes still dedupe by status.
    if (samePaneOwnsRecovery && entry.paneKey === record.paneKey) {
      continue
    }
    const tabId = getAgentStatusTabId(entry)
    const pane = parsePaneKey(entry.paneKey)
    if (
      conversationAgentOf(entry.agentType, entry.harness) !== record.agent ||
      !agentProviderSessionsEqual(record.agent, entry.providerSession, record.providerSession)
    ) {
      continue
    }
    // Live PTYs own provider transcripts across workspace IDs, including after orphan adoption rekeys tabs but not records. Ignore turn state: done can mean a live REPL, so clear queued respawn rather than fork. Pane/shell/transcript survive and manual resume remains possible; the scoped nonlive arm still treats status as historical evidence.
    if (
      pane &&
      tabId === pane.tabId &&
      stablePaneHasLivePty(
        pane.tabId,
        pane.leafId,
        state.ptyIdsByTabId,
        state.terminalLayoutsByTabId[pane.tabId]
      )
    ) {
      return 'settle'
    }
    if (
      entry.state !== 'done' &&
      worktreeTabIds.has(tabId ?? '') &&
      entry.worktreeId === record.worktreeId
    ) {
      return 'settle'
    }
  }

  for (const [tabId, startup] of Object.entries(state.pendingStartupByTabId)) {
    if (
      worktreeTabIds.has(tabId) &&
      startup.launchAgent === record.agent &&
      agentProviderSessionsEqual(
        record.agent,
        startup.resumeProviderSession,
        record.providerSession
      )
    ) {
      return tabId === record.tabId ? 'retain' : 'settle'
    }
  }

  for (const [tabId, claim] of Object.entries(state.automaticAgentResumeClaimsByTabId)) {
    if (
      worktreeTabIds.has(tabId) &&
      claim.worktreeId === record.worktreeId &&
      claim.launchAgent === record.agent &&
      agentProviderSessionsEqual(record.agent, claim.providerSession, record.providerSession)
    ) {
      return tabId === record.tabId ? 'retain' : 'settle'
    }
  }
  return null
}

function providerSessionOwnedElsewhere(
  record: SleepingAgentSessionRecord,
  state: ReturnType<typeof useAppStore.getState>
): boolean {
  // Claim keys handle same-workspace duplicates; finished notes, moved hosts and foreign-machine records cannot claim sessions.
  return Array.from(
    sleepingAgentRecordIndex.providerSessionCandidates(state.sleepingAgentSessionsByPaneKey, record)
  ).some(
    (other) =>
      other.worktreeId !== record.worktreeId &&
      other.agent === record.agent &&
      !isInvalidWorktreeActivationRecord(other) &&
      !activationTreatsNoteAsFinished(other) &&
      sleepingRecordHostAllowsSessionClaim(other, record, state) &&
      agentProviderSessionsEqual(record.agent, other.providerSession, record.providerSession) &&
      recordPaneIsOwnedByPreservedPane(other, state)
  )
}

function replayParkedWorktreeResumeSweep(
  worktreeId: string,
  options: ResumeSleepingAgentSessionsOptions | undefined
): void {
  // Mirror verdicts can settle after navigation; replayed resumes must not steal the current surface.
  const isActive = useAppStore.getState().activeWorktreeId === worktreeId
  // Drop park-time skipClaimKeys; an in-place wake that failed since parking must remain resumable.
  resumeSleepingAgentSessionsForWorktree(worktreeId, {
    ...(options?.onSessionLaunched ? { onSessionLaunched: options.onSessionLaunched } : {}),
    ...(isActive ? {} : { suppressNavigation: true })
  })
}

function parkWorktreeResumeSweepUntilHostMirrorAnswers(
  worktreeId: string,
  mirror: UnhydratedHostMirror,
  options: ResumeSleepingAgentSessionsOptions | undefined
): void {
  const replay = (): void => replayParkedWorktreeResumeSweep(worktreeId, options)
  if (mirror.kind === 'handle') {
    parkUntilHostMirrorHandleLands(mirror.environmentId, worktreeId, mirror.tabId, replay)
    return
  }
  if (!mirror.environmentId) {
    // No paired runtime owns the workspace, so no verdict is coming; the next
    // activation re-runs this sweep once one does.
    return
  }
  parkUntilHostSessionMirrorHydrates(mirror.environmentId, worktreeId, replay)
}

/** What one sweep knows about the workspace before it goes through its records. */
type ResumeSweep = {
  hostAuthority: ReturnType<typeof resolveWorkspaceTerminalHostAuthority>
  activeRecords: readonly SleepingAgentSessionRecord[]
  activeClaimKeys: ReadonlySet<string>
  claimRepresentativeByKey: ReturnType<typeof getClaimRepresentativeRecords>
  /** Grows while the sweep launches. */
  launchedClaimKeys: Set<string>
}

/** The workspace's records this sweep may act on, oldest first. */
function collectSweepRecords(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string
): SleepingAgentSessionRecord[] {
  // Main resumes workspace sleep records in their own panes; only stranded ones get a fresh tab here.
  return sleepingAgentRecordIndex
    .entries(state.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)
    .filter(
      (record) =>
        record.worktreeId === worktreeId &&
        (!isWorkspaceSleepRecord(record) || isStrandedWorkspaceSleepRecord(record, state))
    )
    .sort((a, b) => a.capturedAt - b.capturedAt || a.updatedAt - b.updatedAt)
}

function prepareSweep(
  state: ReturnType<typeof useAppStore.getState>,
  hostAuthority: ResumeSweep['hostAuthority'],
  worktreeRecords: readonly SleepingAgentSessionRecord[]
): ResumeSweep {
  // Why: a tab the user closed never returns, so its record is never a claim representative (the loop settles it) and does not outrank or clear a sibling of the same conversation.
  const validRecords = worktreeRecords.filter(
    (record) =>
      !isInvalidWorktreeActivationRecord(record) &&
      !recordTabWasClosed(record, state.closedTerminalTabTombstonesByTabId)
  )
  const activeRecords = validRecords.filter((record) => !sweepTreatsAsFinished(record))
  return {
    hostAuthority,
    activeRecords,
    activeClaimKeys: new Set(activeRecords.map(getProviderSessionClaimKey)),
    // Why: a record this host may not resume must not outrank, and so delete, one it may.
    claimRepresentativeByKey: getClaimRepresentativeRecords(
      activeRecords.filter((record) => !sleepingRecordNamesAnotherExecutionHost(record, state))
    ),
    launchedClaimKeys: new Set()
  }
}

/** Decides only; the sweep acts on the answer. 'keep' leaves the record for its pane or a later sweep. */
function decideSweptRecord(
  record: SleepingAgentSessionRecord,
  claimKey: string,
  state: ReturnType<typeof useAppStore.getState>,
  sweep: ResumeSweep
): 'keep' | 'settle' | 'launch' {
  const isPaneOwned = recordPaneIsOwnedByPreservedPane(record, state)
  if (sweepTreatsAsFinished(record)) {
    // Completed hibernated agents are passive history; activation preserves display evidence without starting work.
    return !isPaneOwned || sweep.activeClaimKeys.has(claimKey) ? 'settle' : 'keep'
  }
  const disposition = resumeClaimDisposition(record, state, isPaneOwned)
  if (disposition) {
    return disposition === 'retain' ? 'keep' : 'settle'
  }
  if (getCurrentPaneOwnedClaimKeys(sweep.activeRecords).has(claimKey)) {
    return isPaneOwned ? 'keep' : 'settle'
  }
  if (
    sweep.launchedClaimKeys.has(claimKey) ||
    sweep.claimRepresentativeByKey.get(claimKey) !== record
  ) {
    return 'settle'
  }
  // Paired-runtime local rows cannot prove another client’s close versus rekey/pending handle (#21235); only the host authorizes writers. Mirror records represent their claim keys, suppressing native siblings.
  if (isPaneOwned || sweep.hostAuthority === 'live' || isHostMirroredSleepingRecord(record)) {
    return 'keep'
  }
  // Provider sessions span workspaces; stale record IDs must not relaunch a transcript owned by another record’s pane.
  return providerSessionOwnedElsewhere(record, state) ? 'settle' : 'launch'
}

export function resumeSleepingAgentSessionsForWorktree(
  worktreeId: string,
  options?: ResumeSleepingAgentSessionsOptions
): number {
  const state = useAppStore.getState()
  // Before the execution host answers, absent local panes are unverifiable, not exited; resume could fork a live transcript (STA-3500). Retain records for the later sweep; paired runtimes also have finer per-pane mirror parking.
  const hostAuthority = resolveWorkspaceTerminalHostAuthority(state, worktreeId)
  if (hostAuthority === 'unverifiable') {
    return 0
  }
  const worktreeRecords = collectSweepRecords(state, worktreeId)
  const sweep = prepareSweep(state, hostAuthority, worktreeRecords)

  let launched = 0
  for (const record of worktreeRecords) {
    const currentState = useAppStore.getState()
    if (currentState.sleepingAgentSessionsByPaneKey[record.paneKey] !== record) {
      continue
    }
    const claimKey = getProviderSessionClaimKey(record)
    // An in-place hibernation wake owns its record until spawn succeeds; launching or clearing here would duplicate resume.
    // Why the tab check: a claim is per conversation, so a live sibling also kept a lost tab's stale record (#23391).
    if (
      options?.skipClaimKeys?.has(claimKey) &&
      !(isInvalidWorktreeActivationRecord(record) && sleepingRecordTabIsGone(record, currentState))
    ) {
      continue
    }
    // Host-deferred panes own queued startup without PTYs; retain their records for opening instead of clearing as duplicates.
    if (isPaneSpawnDeferred(record.paneKey)) {
      continue
    }
    if (isInvalidWorktreeActivationRecord(record)) {
      settleSweptRecord(record)
      continue
    }
    // Host disagreement does not invalidate this machine-scoped locator. Retain it for manual retry; deleting loses the transcript handle, while wrong-host resume can fail or fork.
    if (sleepingRecordNamesAnotherExecutionHost(record, currentState)) {
      continue
    }
    const unhydratedMirror = findUnhydratedHostMirrorForPane(record, currentState)
    if (unhydratedMirror) {
      // Launch and clear both require mirror evidence; do neither until replay reruns with an authoritative verdict.
      parkWorktreeResumeSweepUntilHostMirrorAnswers(worktreeId, unhydratedMirror, options)
      continue
    }
    const decision = decideSweptRecord(record, claimKey, currentState, sweep)
    if (decision === 'settle') {
      settleSweptRecord(record)
    } else if (decision === 'launch' && launchSleepingAgentSession(record, options)) {
      // Main keeps the record until the fresh tab's start is answered.
      launched += 1
      sweep.launchedClaimKeys.add(claimKey)
      clearPassiveCompletedRecordsForClaimKey(worktreeRecords, claimKey, record.paneKey)
    }
  }
  return launched
}
