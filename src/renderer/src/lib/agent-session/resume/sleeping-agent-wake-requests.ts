import { useAppStore } from '@/store/index'
import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import {
  parseLegacyNumericPaneKey,
  parsePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  hasClosedTerminalTabRecord,
  type ClosedTerminalTabTombstonesByTabId
} from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { getProviderSessionClaimKey } from '../../../../../shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { isWorkspaceSleepRecord } from '../../../../../shared/workspace/lifecycle/workspace-sleep'

// Keyed by record so a replaced record drops its ask; first request wins and expires so a pane that
// never mounts cannot block the sweep from resuming its record forever.
const requestedRecords = new WeakMap<SleepingAgentSessionRecord, number>()
const WAKE_REQUEST_TTL_MS = 5 * 60_000

export function markSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): void {
  if (!requestedRecords.has(record)) {
    requestedRecords.set(record, Date.now())
  }
}

/** Whether the dispatcher promised this record's pane a wake on mount - an ownership proof for the resume sweep. */
export function hasSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): boolean {
  const requestedAt = requestedRecords.get(record)
  // Why the entry stays: an expired request must keep refusing re-marks, so the sweep's fallback fork can run.
  return requestedAt !== undefined && Date.now() - requestedAt <= WAKE_REQUEST_TTL_MS
}

export function getSleepingRecordTabId(record: SleepingAgentSessionRecord): string | null {
  return (
    record.tabId ??
    parsePaneKey(record.paneKey)?.tabId ??
    parseLegacyNumericPaneKey(record.paneKey)?.tabId ??
    null
  )
}

/** A closed tab never returns; a status landing after the close can still re-record its pane. A
 *  process exit keeps its records on purpose (closeTab), so only an intentional close counts. */
export function recordTabWasClosed(
  record: SleepingAgentSessionRecord,
  tombstones: ClosedTerminalTabTombstonesByTabId
): boolean {
  const tabId = getSleepingRecordTabId(record)
  return (
    tabId !== null &&
    hasClosedTerminalTabRecord(tombstones, tabId, record.worktreeId) &&
    tombstones[tabId]?.reason !== 'pty-exit'
  )
}

/** Asks the named tabs' sleeping agents to start when their panes mount hidden. */

type RequestSleepingAgentWakeOnMountOptions = {
  paneKey?: string
  skipClaimKeys?: ReadonlySet<string>
}

/** Skips claim keys the host still holds live: waking them adds a second writer (STA-3859). */
export function requestSleepingAgentWakeOnMount(
  worktreeId: string,
  tabIds: readonly string[],
  options?: RequestSleepingAgentWakeOnMountOptions
): void {
  const paneKey = options?.paneKey
  const skipClaimKeys = options?.skipClaimKeys
  const wanted = new Set(tabIds)
  if (paneKey) {
    // A targeted wake authorizes its one record, not the workspace's, while still honoring host claims (STA-3859).
    const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
    const tabId = record ? getSleepingRecordTabId(record) : null
    if (
      record?.worktreeId === worktreeId &&
      tabId !== null &&
      wanted.has(tabId) &&
      skipClaimKeys?.has(getProviderSessionClaimKey(record)) !== true
    ) {
      markSleepingAgentWakeRequest(record)
    }
    return
  }
  for (const [, record] of sleepingAgentRecordIndex.entries(
    useAppStore.getState().sleepingAgentSessionsByPaneKey,
    worktreeId
  )) {
    // Never mark explicit sleep (#11598), host-claimed (reattach) or main-owned workspace sleep.
    if (
      record.restoreOnTabOpenOnly === true ||
      isWorkspaceSleepRecord(record) ||
      skipClaimKeys?.has(getProviderSessionClaimKey(record)) === true
    ) {
      continue
    }
    const tabId = getSleepingRecordTabId(record)
    if (record.worktreeId === worktreeId && tabId !== null && wanted.has(tabId)) {
      markSleepingAgentWakeRequest(record)
    }
  }
}

// Why record identity: a removed or replaced record drops its token, so an abandoned wake retains nothing.
const mailWakeLaunchTokens = new WeakMap<SleepingAgentSessionRecord, string>()

/** A mail wake's resume launches under main's attempt id, so main can tell which process it started. */
export function rememberMailWakeLaunchToken(
  paneKey: string,
  launchToken: string | undefined
): void {
  const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
  if (record && launchToken) {
    mailWakeLaunchTokens.set(record, launchToken)
  } else if (record) {
    mailWakeLaunchTokens.delete(record)
  }
}

export function forgetMailWakeLaunchToken(paneKey: string, launchToken: string): void {
  const record = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
  if (record && mailWakeLaunchTokens.get(record) === launchToken) {
    mailWakeLaunchTokens.delete(record)
  }
}

/** Read, not taken: every startup built for this wake (probes included) launches under main's id
 *  until the wake settles or the record is replaced. */
export function mailWakeLaunchToken(
  record: SleepingAgentSessionRecord | undefined
): string | undefined {
  return record ? mailWakeLaunchTokens.get(record) : undefined
}

export function takeSleepingAgentWakeRequest(record: SleepingAgentSessionRecord): boolean {
  return requestedRecords.delete(record)
}
