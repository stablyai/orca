import { useEffect } from 'react'
import { useAppStore } from '@/store/index'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isPresenceConfirmed,
  subscribeAutoAckPresenceSignals
} from '@/attention/agent-auto-ack-presence'
import { isResourceManagerOpen } from '../status-bar/resources/resource-manager-open-request'
import {
  isOrcaChatHistoryNoticeEligible,
  isPerfNoticeOff,
  type PerfNoticeId
} from '../../../../shared/perf-notices/perf-notice-settings'
import { canShowPerfNotice, pickLeastRecentlyShownPerfNotice } from './perf-notice-ledger'
import {
  isDiskAlmostFull,
  isMemoryUnderPressure
} from '../../../../shared/diagnostics/perf-notice-signals'
import {
  ORCA_CHAT_HISTORY_NOTICE_BYTES,
  type OrcaChatHistoryDiskUsage
} from '../../../../shared/workspace-cleanup/orca-chat-history-disk-usage'
import { HIDDEN_TAB_MIN } from './perf-notice-rules'
import { memorySaverHours, showPerfNotice, type PerfNotice } from './perf-notice-toast'
import type { OldOrcaChatsPreview } from '../../../../shared/workspace-cleanup/old-orca-chats'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const READ_INTERVAL_MS = 5 * MINUTE
const QUIET_RETRY_MS = 15_000
const HIDDEN_TABS_RECHECK_MS = 10 * MINUTE
const CHAT_HISTORY_RECHECK_MS = 10 * MINUTE
const CHAT_HISTORY_TIMEOUT_MS = 10_000
const OLD_CHATS_MEASURE_INTERVAL_MS = 24 * HOUR
const OLD_CHATS_MEASURE_TIMEOUT_MS = 60_000
const TYPING_QUIET_MS = 5_000

function mayShow(id: PerfNoticeId, now: number): boolean {
  return !isPerfNoticeOff(useAppStore.getState().settings, id) && canShowPerfNotice(id, now)
}

/** A notice that offers a setting no longer applies once that setting is on. */
function stillApplies(notice: PerfNotice): boolean {
  const settings = useAppStore.getState().settings
  if (notice.id === 'hidden-browser-tabs') {
    return settings?.browserGuestWorktreeRetentionBudget === false
  }
  if (notice.id === 'orca-chat-history') {
    return isOrcaChatHistoryNoticeEligible(settings)
  }
  return true
}

/** Why the loop must hold off; rechecked after every await before anything shows. */
type Gate = () => boolean

type NoticeTracking = {
  hiddenTabsCheckedAt: number
  chatHistoryCheckedAt: number
  chatHistoryMeasuredAt: number
}

async function nextNotice(
  now: number,
  blocked: Gate,
  tracking: NoticeTracking
): Promise<PerfNotice | null> {
  // Why: a notice that can't show (off, snoozed, capped) never pays for its reading.
  if (mayShow('disk-almost-full', now) || mayShow('memory-pressure', now)) {
    // Why: disk-off must not pay for (or wait on) a workspace disk scan for a memory-only warning.
    const signals = await window.api.memory.readPerfNoticeSignals({
      includeDisk: mayShow('disk-almost-full', now)
    })
    if (blocked()) {
      return null
    }
    const disk =
      mayShow('disk-almost-full', now) && signals?.disk && isDiskAlmostFull(signals.disk)
        ? signals.disk
        : null
    const memoryPressed =
      mayShow('memory-pressure', now) && signals?.memory && isMemoryUnderPressure(signals.memory)
    const picked = pickLeastRecentlyShownPerfNotice([
      ...(disk ? (['disk-almost-full'] as const) : []),
      ...(memoryPressed ? (['memory-pressure'] as const) : [])
    ])
    if (picked === 'disk-almost-full' && disk) {
      return { id: 'disk-almost-full', freeBytes: disk.freeBytes }
    }
    if (picked === 'memory-pressure') {
      return { id: 'memory-pressure' }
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
  if (
    !isOrcaChatHistoryNoticeEligible(useAppStore.getState().settings) ||
    now - tracking.chatHistoryCheckedAt < CHAT_HISTORY_RECHECK_MS ||
    !mayShow('orca-chat-history', now)
  ) {
    return null
  }
  tracking.chatHistoryCheckedAt = now
  const target = runtimeTargetForOwnerEnvironment(null)
  const usage = await withTimeout(
    callRuntimeRpc<OrcaChatHistoryDiskUsage>(
      target,
      'workspaceCleanup.orcaChatHistoryDiskUsage',
      undefined,
      { timeoutMs: CHAT_HISTORY_TIMEOUT_MS }
    ),
    CHAT_HISTORY_TIMEOUT_MS,
    null
  )
  if (
    blocked() ||
    !usage ||
    usage.bytes < ORCA_CHAT_HISTORY_NOTICE_BYTES ||
    now - tracking.chatHistoryMeasuredAt < OLD_CHATS_MEASURE_INTERVAL_MS ||
    !mayShow('orca-chat-history', Date.now()) ||
    !isOrcaChatHistoryNoticeEligible(useAppStore.getState().settings)
  ) {
    return null
  }
  tracking.chatHistoryMeasuredAt = Date.now()
  const preview = await withTimeout(
    callRuntimeRpc<OldOrcaChatsPreview | null>(target, 'workspaceCleanup.oldOrcaChats', undefined, {
      timeoutMs: OLD_CHATS_MEASURE_TIMEOUT_MS
    }),
    OLD_CHATS_MEASURE_TIMEOUT_MS,
    null
  )
  return !preview || preview.bytes < ORCA_CHAT_HISTORY_NOTICE_BYTES
    ? null
    : { id: 'orca-chat-history', ...preview }
}

/** One read at a time, only while this window is focused and the user is present (shared presence
 *  tracker); input or focus restarts it after the user comes back. */
function startPerfNoticeLoop(): () => void {
  const tracking: NoticeTracking = {
    hiddenTabsCheckedAt: 0,
    chatHistoryCheckedAt: 0,
    chatHistoryMeasuredAt: 0
  }
  let timer: ReturnType<typeof setTimeout> | null = null
  let reading = false
  let disposed = false
  let lastKeyAt = 0
  let retainedNotice: Extract<PerfNotice, { id: 'orca-chat-history' }> | null = null
  const isQuietTime = (): boolean =>
    Date.now() - lastKeyAt < TYPING_QUIET_MS ||
    useAppStore.getState().activeModal !== 'none' ||
    useAppStore.getState().activeView === 'settings' ||
    isResourceManagerOpen()
  const isIdle = (): boolean => disposed || !document.hasFocus() || !isPresenceConfirmed()
  const blocked: Gate = () => isIdle() || isQuietTime()
  const clear = (): void => {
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
      const now = Date.now()
      if (retainedNotice && retainedNotice.expiresAt <= now) {
        retainedNotice = null
        tracking.chatHistoryMeasuredAt = 0
      }
      const notice = retainedNotice ?? (await nextNotice(now, blocked, tracking))
      const shownAt = Date.now()
      retainedNotice = null
      // Why: during the read, another window may have shown a toast, or the user changed a setting.
      if (
        !disposed &&
        notice &&
        (notice.id !== 'orca-chat-history' || notice.expiresAt > shownAt) &&
        mayShow(notice.id, shownAt) &&
        stillApplies(notice)
      ) {
        if (!blocked()) {
          showPerfNotice(notice, shownAt)
        } else if (notice.id === 'orca-chat-history') {
          retainedNotice = notice
        }
      }
    } catch {
      // A failed reading waits for the next interval instead of retrying hot.
    } finally {
      reading = false
    }
    schedule(retainedNotice ? QUIET_RETRY_MS : READ_INTERVAL_MS)
  }
  const onActivity = (): void => {
    if (timer === null && !reading) {
      schedule(retainedNotice ? 0 : MINUTE)
    }
  }
  const onKey = (): void => {
    lastKeyAt = Date.now()
  }
  window.addEventListener('blur', clear)
  window.addEventListener('keydown', onKey, { capture: true, passive: true })
  const unsubscribe = subscribeAutoAckPresenceSignals(onActivity, onActivity)
  onActivity()
  return () => {
    disposed = true
    retainedNotice = null
    clear()
    unsubscribe()
    window.removeEventListener('blur', clear)
    window.removeEventListener('keydown', onKey, { capture: true })
  }
}

/** Disk, memory and hidden-tab toasts for this machine. */
export function usePerfNotices(): void {
  // Why: a paired web client's disk and tabs live on the host, not on this machine.
  useEffect(() => (isPairedWebClientWindow() ? undefined : startPerfNoticeLoop()), [])
}
