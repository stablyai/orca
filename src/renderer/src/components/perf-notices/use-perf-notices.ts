import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isPresenceConfirmed,
  subscribeAutoAckPresenceSignals
} from '@/attention/agent-auto-ack-presence'
import { isResourceManagerOpen } from '../status-bar/resources/resource-manager-open-request'
import {
  isPerfNoticeOff,
  type PerfNoticeId
} from '../../../../shared/perf-notices/perf-notice-settings'
import { canShowPerfNotice } from './perf-notice-ledger'
import { isDiskAlmostFull } from '../../../../shared/diagnostics/perf-notice-signals'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  CODEX_HISTORY_NOTICE_BYTES,
  type CodexHistoryDiskUsage
} from '../../../../shared/workspace-cleanup/codex-history-disk-usage'
import { HIDDEN_TAB_MIN } from './perf-notice-rules'
import { memorySaverHours, showPerfNotice, type PerfNotice } from './perf-notice-toast'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const READ_INTERVAL_MS = 5 * MINUTE
const QUIET_RETRY_MS = 15_000
const HIDDEN_TABS_RECHECK_MS = 10 * MINUTE
const TYPING_QUIET_MS = 5_000

function mayShow(id: PerfNoticeId, now: number): boolean {
  return !isPerfNoticeOff(useAppStore.getState().settings, id) && canShowPerfNotice(id, now)
}

/** A notice that offers a setting no longer applies once that setting is on or already shown. */
function stillApplies(notice: PerfNotice): boolean {
  const { settings, codexHistoryCleanupNoticeSeen } = useAppStore.getState()
  if (notice.id === 'hidden-browser-tabs') {
    return settings?.browserGuestWorktreeRetentionBudget === false
  }
  return (
    notice.id !== 'codex-history' ||
    (!codexHistoryCleanupNoticeSeen && settings?.deleteAgentTranscriptsWithWorkspace !== true)
  )
}

/** Why the loop must hold off; rechecked after every await before anything shows. */
type Gate = () => boolean

const CODEX_HISTORY_MAX_FAILURES = 3

type NoticeTracking = {
  hiddenTabsCheckedAt: number
  codexHistoryChecked: boolean
  codexHistoryFailures: number
  codexHistoryConsumerId: string | null
}

async function readCodexHistoryNotice(
  blocked: Gate,
  tracking: NoticeTracking
): Promise<PerfNotice | null> {
  const consumerId = createNonSecureContextUuid()
  tracking.codexHistoryConsumerId = consumerId
  try {
    const usage = await callRuntimeRpc<CodexHistoryDiskUsage>(
      runtimeTargetForOwnerEnvironment(null),
      'workspaceCleanup.codexHistoryDiskUsage',
      { consumerId, scope: 'deletedWorkspaces' },
      { timeoutMs: 2 * MINUTE }
    )
    const freeableBytes = usage.freeableBytes ?? 0
    if (tracking.codexHistoryConsumerId !== consumerId) {
      return null
    }
    tracking.codexHistoryFailures = 0
    if (usage.bytes < CODEX_HISTORY_NOTICE_BYTES || freeableBytes <= 0) {
      tracking.codexHistoryChecked = true
      return null
    }
    if (blocked()) {
      return null
    }
    tracking.codexHistoryChecked = true
    return { id: 'codex-history', freeableBytes, complete: usage.complete }
  } catch {
    if (tracking.codexHistoryConsumerId === consumerId) {
      tracking.codexHistoryFailures += 1
    }
    return null
  } finally {
    if (tracking.codexHistoryConsumerId === consumerId) {
      tracking.codexHistoryConsumerId = null
    }
  }
}

async function nextNotice(
  now: number,
  blocked: Gate,
  tracking: NoticeTracking
): Promise<PerfNotice | null> {
  // Why: a notice that can't show (off, snoozed, capped) never pays for its reading.
  if (mayShow('disk-almost-full', now)) {
    const signals = await window.api.memory.readPerfNoticeSignals()
    if (blocked()) {
      return null
    }
    if (signals?.disk && isDiskAlmostFull(signals.disk)) {
      return { id: 'disk-almost-full' }
    }
  }
  if (
    useAppStore.getState().settings?.browserGuestWorktreeRetentionBudget === false &&
    now - tracking.hiddenTabsCheckedAt >= HIDDEN_TABS_RECHECK_MS &&
    mayShow('hidden-browser-tabs', now)
  ) {
    tracking.hiddenTabsCheckedAt = now
    const hours = memorySaverHours()
    const count = await window.api.memory.countHiddenBrowserPages(hours * HOUR)
    if (blocked()) {
      return null
    }
    if (count >= HIDDEN_TAB_MIN) {
      return { id: 'hidden-browser-tabs', count, hours }
    }
  }
  // Why: Windows lists each history folder whole (opendir there can crash, #50875), so nothing walks unasked.
  if (
    !isWindowsDesktopClient() &&
    !tracking.codexHistoryChecked &&
    tracking.codexHistoryFailures < CODEX_HISTORY_MAX_FAILURES &&
    !useAppStore.getState().codexHistoryCleanupNoticeSeen &&
    useAppStore.getState().settings?.deleteAgentTranscriptsWithWorkspace !== true &&
    mayShow('codex-history', now)
  ) {
    return readCodexHistoryNotice(blocked, tracking)
  }
  return null
}

/** One read at a time, only while this window is focused and the user is present (shared presence
 *  tracker); input or focus restarts it after the user comes back. */
function startPerfNoticeLoop(): () => void {
  const tracking: NoticeTracking = {
    hiddenTabsCheckedAt: 0,
    codexHistoryChecked: false,
    codexHistoryFailures: 0,
    codexHistoryConsumerId: null
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let reading = false
  let disposed = false
  let lastKeyAt = 0
  const isQuietTime = (): boolean =>
    Date.now() - lastKeyAt < TYPING_QUIET_MS ||
    useAppStore.getState().activeModal !== 'none' ||
    useAppStore.getState().activeView === 'settings' ||
    isResourceManagerOpen()
  const isIdle = (): boolean => disposed || !document.hasFocus() || !isPresenceConfirmed()
  const blocked: Gate = () => isIdle() || isQuietTime()
  const clear = (): void => {
    // Why: a window that stops watching leaves the walk, which stops once no reader waits.
    if (tracking.codexHistoryConsumerId !== null) {
      const consumerId = tracking.codexHistoryConsumerId
      tracking.codexHistoryConsumerId = null
      void callRuntimeRpc(
        runtimeTargetForOwnerEnvironment(null),
        'workspaceCleanup.releaseCodexHistoryDiskUsage',
        { consumerId }
      ).catch(() => undefined)
    }
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (delayMs: number): void => {
    clear()
    if (!reading && !isIdle()) {
      timer = setTimeout(() => void tick(), delayMs)
    }
  }
  const tick = async (): Promise<void> => {
    timer = null
    if (isIdle()) {
      return
    }
    if (isQuietTime()) {
      schedule(QUIET_RETRY_MS)
      return
    }
    reading = true
    try {
      const notice = await nextNotice(Date.now(), blocked, tracking)
      const shownAt = Date.now()
      // Why: during the read, another window may have shown a toast, or the user changed a setting.
      if (notice && !blocked() && mayShow(notice.id, shownAt) && stillApplies(notice)) {
        if (notice.id === 'codex-history') {
          // Mark before showing so a reload or second window never repeats this one-shot toast.
          useAppStore.getState().markCodexHistoryCleanupNoticeSeen()
        }
        showPerfNotice(notice, shownAt)
      }
    } catch {
      // A failed reading waits for the next interval instead of retrying hot.
    } finally {
      reading = false
    }
    schedule(READ_INTERVAL_MS)
  }
  const onActivity = (): void => {
    if (timer === null && !reading) {
      schedule(MINUTE)
    }
  }
  const onKey = (): void => {
    lastKeyAt = Date.now()
  }
  const onBlur = (): void => {
    // The next focused period gets a fresh retry budget for a failed read.
    tracking.codexHistoryFailures = 0
    clear()
  }
  window.addEventListener('blur', onBlur)
  window.addEventListener('keydown', onKey, { capture: true, passive: true })
  const unsubscribe = subscribeAutoAckPresenceSignals(onActivity, onActivity)
  onActivity()
  return () => {
    disposed = true
    clear()
    unsubscribe()
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('keydown', onKey, { capture: true })
  }
}

/** Disk and hidden-tab toasts for this machine. */
export function usePerfNotices(): void {
  // Why: a paired web client's disk and tabs live on the host, not on this machine.
  useEffect(() => (isPairedWebClientWindow() ? undefined : startPerfNoticeLoop()), [])
}
