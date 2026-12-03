import { sameSleepingRecordFact } from '../identity/pane-tab-conversation-resolution'
import { useAppStore } from '@/store/index'
import { getRemoteRuntimePtyEnvironmentId } from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { getWorktreeDeleteStateKey } from '@/store/slices/worktrees/teardown/worktree-delete-state'
import { onScreenHostId } from '@/store/slices/workspace-attention/workspace-unread-flag-reads'
import { awaitsWorktreeDeleteRetry } from '@/lib/workspace/activation/initial-surface/automatic-default-surface'
import * as hosts from '../../../../../shared/execution-host/execution-host'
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
import { getProviderSessionClaimKey } from '#shared/agent-session/lifecycle/resume/sleeping-record-legacy-pane-key'
import { isWorkspaceSleepRecord } from '#shared/workspace/lifecycle/workspace-sleep'
import {
  clearSleepingAgentWakeRequest,
  hasSleepingAgentWakeRequest,
  markSleepingAgentWakeRequest,
  takeSleepingAgentWakeMark
} from './sleeping-agent-wake-marks'

export { hasSleepingAgentWakeRequest, markSleepingAgentWakeRequest }

export type RetainedWake = {
  host?: hosts.ExecutionHostId
  current: (owner?: hosts.ExecutionHostId) => SleepingAgentSessionRecord | undefined
  release: (action?: 'retry') => void
}
type TargetedWake = RetainedWake & { claim?: symbol }
const requestedRecords = new WeakMap<SleepingAgentSessionRecord, TargetedWake | 'sweep'>()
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
  options?: RequestSleepingAgentWakeOnMountOptions | string
): void {
  const normalized = typeof options === 'string' ? { paneKey: options } : options
  const paneKey = normalized?.paneKey
  const skipClaimKeys = normalized?.skipClaimKeys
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
      requestPaneWake(record, paneKey)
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
    if (
      record.worktreeId === worktreeId &&
      tabId !== null &&
      wanted.has(tabId) &&
      !requestedRecords.has(record)
    ) {
      requestedRecords.set(record, 'sweep')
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

// A deletion can start, fail and be dismissed before a hidden pane ever consumes its request.
export function requestPaneWake(
  record: SleepingAgentSessionRecord,
  paneKey: string,
  owner?: hosts.ExecutionHostId
): void {
  const previous = requestedRecords.get(record)
  if (previous && previous !== 'sweep') {
    previous.release()
  }
  const { worktreeId } = record
  const tabId = getSleepingRecordTabId(record)
  const state = useAppStore.getState()
  const host =
    owner ??
    state.unifiedTabsByWorktree[worktreeId]?.find(
      (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
    )?.executionHostId ??
    onScreenHostId(state, worktreeId) ??
    state.getKnownWorktreeById(worktreeId)?.hostId
  const request = retainSleepingAgentWake(record, paneKey, host)
  if (request) {
    requestedRecords.set(record, request)
  }
}

export function retainSleepingAgentWake(
  record: SleepingAgentSessionRecord,
  paneKey: string,
  host: hosts.ExecutionHostId | undefined,
  clearRunning?: () => void
): RetainedWake | undefined {
  const { worktreeId } = record
  const removal = () => {
    const state = useAppStore.getState()
    const key = getWorktreeDeleteStateKey(state, worktreeId, host)
    const entry = state.deleteStateByWorktreeId[key]
    return entry?.phase === 'queued' ? undefined : entry
  }
  const deletion = removal()
  if (deletion?.isDeleting) {
    return
  }
  const clear = clearRunning ?? (() => requestedRecords.delete(record))
  const markedRecord = record
  const unsubscribe = subscribeAppStoreKeys(
    ['deleteStateByWorktreeId', 'sleepingAgentSessionsByPaneKey'],
    () => {
      const next = useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]
      // Launch registration refreshes the same capture during a running wake.
      const sameSleep = next && next.capturedAt === record.capturedAt
      if (clearRunning && sameSleep && sameSleepingRecordFact(record, next)) {
        record = next
      }
      if (removal() !== deletion || next !== record) {
        request.release()
      }
    }
  )
  const held = awaitsWorktreeDeleteRetry(worktreeId, host)
  let active = true
  const request: RetainedWake = {
    host,
    current(owner = host) {
      if (!active || useAppStore.getState().getKnownWorktreeById(worktreeId, owner)?.removing) {
        return
      }
      return held || !awaitsWorktreeDeleteRetry(worktreeId, owner) ? record : undefined
    },
    release(action) {
      const retry = action === 'retry' && request.current()
      unsubscribe()
      active = false
      clear()
      clearSleepingAgentWakeRequest(markedRecord)
      clearSleepingAgentWakeRequest(record)
      const pending = retry && requestedRecords.get(retry)
      if (retry && (!pending || pending === 'sweep')) {
        requestPaneWake(retry, paneKey, host)
      }
    }
  }
  return request
}

/** A refused start may be retried by the next mount of this same sleeping pane. */
export function claimPaneWake(record: SleepingAgentSessionRecord, host?: hosts.ExecutionHostId) {
  const wake = requestedRecords.get(record)
  if (!wake || wake === 'sweep' || wake.claim) {
    return
  }
  const owner = wake.host ?? host
  if (owner && host && owner !== host) {
    const state = useAppStore.getState()
    const row = state.getKnownWorktreeById(record.worktreeId, owner)
    // A mirrored PTY can identify its runtime before the catalog learns that route.
    const tabId = getSleepingRecordTabId(record)
    const pane = parsePaneKey(record.paneKey)
    const saved = pane && state.terminalLayoutsByTabId[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
    const tab = state.tabsByWorktree[record.worktreeId]?.find((item) => item.id === tabId)
    const runtime =
      row?.runtimeOwnerEnvironmentId ??
      getRemoteRuntimePtyEnvironmentId(saved ?? '') ??
      getRemoteRuntimePtyEnvironmentId(tab?.ptyId ?? '')
    if (!runtime || hosts.toRuntimeExecutionHostId(runtime) !== host) {
      return
    }
  }
  if (!wake.current(owner)) {
    wake.release()
    return
  }
  const claim = Symbol()
  wake.claim = claim
  return {
    retry: () => {
      if (wake.claim === claim) {
        wake.claim = undefined
      }
    },
    release: () => {
      if (wake.claim === claim && requestedRecords.get(record) === wake) {
        wake.release()
      }
    }
  }
}

export function hasTargetedWake(record: SleepingAgentSessionRecord): boolean {
  const wake = requestedRecords.get(record)
  return !!wake && wake !== 'sweep'
}

export function takeSleepingAgentWakeRequest(
  record: SleepingAgentSessionRecord,
  targetedOnly = false,
  host?: hosts.ExecutionHostId
): boolean | 'sweep' {
  if (!targetedOnly && requestedRecords.get(record) === 'sweep') {
    requestedRecords.delete(record)
    clearSleepingAgentWakeRequest(record)
    return 'sweep'
  }
  const marked = takeSleepingAgentWakeMark(record)
  const wake = claimPaneWake(record, host)
  wake?.release()
  return !!wake || (!targetedOnly && marked)
}
