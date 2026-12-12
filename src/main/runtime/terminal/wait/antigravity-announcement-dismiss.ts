import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { hasAntigravityAnnouncementBanner } from './antigravity-readiness-screen'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import type { LaunchedAgentForeground } from './launched-agent-foreground'

export const MAX_ANNOUNCEMENT_DISMISS_ATTEMPTS = 5
export const ANNOUNCEMENT_DISMISS_KEY = '\x1b'
const POST_ESC_OUTPUT_WAIT_MS = 750
const POST_ESC_REPAINT_SETTLE_MS = 150

export type AntigravityAnnouncementDismissRuntime = Pick<
  OrcaRuntimeService,
  'readTerminal' | 'sendTerminal'
> &
  Partial<Pick<OrcaRuntimeService, 'subscribeToTerminalData' | 'getTerminalPtyIdForHandle'>> & {
    readLaunchedAgentForeground?: (
      ptyId: string,
      agent: 'antigravity'
    ) => Promise<LaunchedAgentForeground>
  }

function canDismissAntigravityAnnouncement(
  runtime: Partial<AntigravityAnnouncementDismissRuntime>
): runtime is AntigravityAnnouncementDismissRuntime {
  return typeof runtime.readTerminal === 'function' && typeof runtime.sendTerminal === 'function'
}

/** Wait for fresh worker TUI readiness; if Antigravity stops on a dismissible startup announcement card, dismiss it with Esc and re-verify readiness. */
export async function waitForLaunchTuiIdle(
  runtime: Pick<OrcaRuntimeService, 'waitForTerminal'> &
    Partial<AntigravityAnnouncementDismissRuntime>,
  handle: string,
  agent: TuiAgent,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeTerminalWait> {
  const wait = (ms: number): Promise<RuntimeTerminalWait> =>
    runtime.waitForTerminal(handle, {
      condition: 'tui-idle',
      timeoutMs: ms,
      launchReadiness: true,
      ...(signal ? { signal } : {})
    })
  const deadline = Date.now() + timeoutMs
  const result = await wait(timeoutMs)
  if (
    agent !== 'antigravity' ||
    result.satisfied ||
    result.blockedReason !== 'agent-startup-menu-prompt' ||
    !canDismissAntigravityAnnouncement(runtime)
  ) {
    return result
  }
  return dismissAntigravityAnnouncementBanners({
    runtime,
    handle,
    ptyId: runtime.getTerminalPtyIdForHandle?.(handle) ?? null,
    initialResult: result,
    deadline,
    signal,
    waitAgain: wait
  })
}

/** Wait for a reused worker pane; if Antigravity stopped on a dismissible startup announcement card
 *  (or a stale tail copy of one already dismissed on screen), verify/dismiss it and re-wait (#59684). */
export async function waitForReusedWorkerTuiIdle(
  runtime: Pick<OrcaRuntimeService, 'waitForTerminal'> &
    Partial<AntigravityAnnouncementDismissRuntime>,
  handle: string,
  agent: TuiAgent | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeTerminalWait> {
  const wait = (ms: number): Promise<RuntimeTerminalWait> =>
    runtime.waitForTerminal(handle, {
      condition: 'tui-idle',
      timeoutMs: ms,
      acceptsMidTurnInput: true,
      ...(signal ? { signal } : {})
    })
  const deadline = Date.now() + timeoutMs
  const result = await wait(timeoutMs)
  if (
    (agent !== undefined && agent !== 'antigravity') ||
    result.satisfied ||
    result.blockedReason !== 'agent-startup-menu-prompt' ||
    !canDismissAntigravityAnnouncement(runtime)
  ) {
    return result
  }
  return dismissAntigravityAnnouncementBanners({
    runtime,
    handle,
    ptyId: runtime.getTerminalPtyIdForHandle?.(handle) ?? null,
    initialResult: result,
    deadline,
    signal,
    waitAgain: wait
  })
}

/** Whether a waiting worker pane still shows a blocking prompt; clears stale Antigravity banner tails on screen. */
export async function isWorkerStartStillBlocked(
  runtime: Pick<OrcaRuntimeService, 'waitForTerminal'> &
    Partial<Pick<OrcaRuntimeService, 'readTerminal'>>,
  handle: string,
  reusesTerminal: boolean
): Promise<boolean> {
  const mode = reusesTerminal ? { acceptsMidTurnInput: true } : { launchReadiness: true }
  const probeWait = () =>
    runtime
      .waitForTerminal(handle, { condition: 'tui-idle', ...mode, timeoutMs: 1 })
      .catch(() => null)
  const probe = await probeWait()
  if (probe?.satisfied !== false || probe.blockedReason === undefined) {
    return false
  }
  if (
    probe.blockedReason !== 'agent-startup-menu-prompt' ||
    typeof runtime.readTerminal !== 'function'
  ) {
    return true
  }
  const screen = await Promise.resolve()
    .then(() => runtime.readTerminal?.(handle, { screen: true }))
    .catch(() => null)
  if (
    !screen ||
    screen.source === 'screen-unavailable' ||
    hasAntigravityAnnouncementBanner(screen.tail) ||
    detectTerminalWaitBlockedReason(screen.tail.join('\n')) !== null
  ) {
    return true
  }
  // Only unblock once readiness itself observes the refreshed screen; if readTerminal did not
  // refresh the cache that waitForTerminal reads, stay blocked to avoid spinning the background loop.
  const recheck = await probeWait()
  return recheck?.satisfied === false && recheck.blockedReason !== undefined
}

function screenShowsDismissibleAnnouncement(
  screen: Awaited<ReturnType<OrcaRuntimeService['readTerminal']>> | null
): boolean {
  return (
    screen !== null &&
    screen.source !== 'screen-unavailable' &&
    !screen.draft &&
    hasAntigravityAnnouncementBanner(screen.tail) &&
    detectTerminalWaitBlockedReason(screen.tail.join('\n')) === null
  )
}

/** Dismiss stacked Antigravity startup announcement cards (`esc to dismiss`) before typing a worker's brief. */
export async function dismissAntigravityAnnouncementBanners(args: {
  runtime: AntigravityAnnouncementDismissRuntime
  handle: string
  ptyId: string | null
  initialResult: RuntimeTerminalWait
  deadline: number
  signal?: AbortSignal
  waitAgain: (remainingMs: number) => Promise<RuntimeTerminalWait>
}): Promise<RuntimeTerminalWait> {
  const { runtime, handle, ptyId, deadline, signal } = args
  let result = args.initialResult
  let retriedAfterScreenClear = false
  // A live screen with no banner or other blocker proves a stale tail copy was already dismissed;
  // re-wait once (without sending a spurious Esc) now that the fresh screen is cached.
  const retryOnceIfCleanScreen = async (
    candidate: Awaited<ReturnType<OrcaRuntimeService['readTerminal']>> | null
  ): Promise<RuntimeTerminalWait> => {
    if (
      !retriedAfterScreenClear &&
      candidate &&
      candidate.source !== 'screen-unavailable' &&
      !candidate.draft &&
      !hasAntigravityAnnouncementBanner(candidate.tail) &&
      detectTerminalWaitBlockedReason(candidate.tail.join('\n')) === null
    ) {
      retriedAfterScreenClear = true
      const remainingMs = deadline - Date.now()
      if (!signal?.aborted && remainingMs > 0) {
        return args.waitAgain(remainingMs)
      }
    }
    return result
  }
  for (let attempt = 0; attempt < MAX_ANNOUNCEMENT_DISMISS_ATTEMPTS; attempt += 1) {
    if (signal?.aborted || deadline - Date.now() <= 0) {
      return result
    }
    const screen = await Promise.resolve()
      .then(() => runtime.readTerminal(handle, { screen: true }))
      .catch(() => null)
    if (!screen || screen.source === 'screen-unavailable' || screen.draft) {
      return result
    }
    if (!hasAntigravityAnnouncementBanner(screen.tail)) {
      return retryOnceIfCleanScreen(screen)
    }
    if (detectTerminalWaitBlockedReason(screen.tail.join('\n')) !== null) {
      return result
    }
    if (ptyId && runtime.readLaunchedAgentForeground) {
      const foreground = await runtime
        .readLaunchedAgentForeground(ptyId, 'antigravity')
        .catch(() => null)
      if (foreground === 'shell') {
        return result
      }
      // Re-verify the live screen after the async foreground probe so a newly arrived permission
      // dialog or draft never receives Esc, and a banner dismissed mid-probe re-waits cleanly.
      const recheck = await Promise.resolve()
        .then(() => runtime.readTerminal(handle, { screen: true }))
        .catch(() => null)
      if (!screenShowsDismissibleAnnouncement(recheck)) {
        return retryOnceIfCleanScreen(recheck)
      }
    }
    const waitBudget = Math.min(POST_ESC_OUTPUT_WAIT_MS, Math.max(1, deadline - Date.now()))
    const repaint = waitForOutputOrDelay(runtime, ptyId, waitBudget, signal)
    const sent = await runtime
      .sendTerminal(
        handle,
        { text: ANNOUNCEMENT_DISMISS_KEY },
        { inputKind: 'launch', ...(signal ? { signal } : {}) }
      )
      .catch(() => null)
    if (!sent?.accepted) {
      repaint.cancel()
      return result
    }
    await repaint.done
    const remainingMs = deadline - Date.now()
    if (signal?.aborted || remainingMs <= 0) {
      return result
    }
    result = await args.waitAgain(remainingMs)
    if (result.satisfied || result.blockedReason !== 'agent-startup-menu-prompt') {
      return result
    }
  }
  return result
}

function waitForOutputOrDelay(
  runtime: Partial<Pick<OrcaRuntimeService, 'subscribeToTerminalData'>>,
  ptyId: string | null,
  maxWaitMs: number,
  signal?: AbortSignal
): { done: Promise<void>; cancel: () => void } {
  let cancel = (): void => {}
  const done = new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    let settled = false
    let settleTimer: ReturnType<typeof setTimeout> | null = null
    let unsubscribe: (() => void) | null = null
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(hardTimer)
      if (settleTimer) {
        clearTimeout(settleTimer)
      }
      unsubscribe?.()
      signal?.removeEventListener('abort', finish)
      resolve()
    }
    cancel = finish
    const hardTimer = setTimeout(finish, maxWaitMs)
    signal?.addEventListener('abort', finish, { once: true })
    if (ptyId && runtime.subscribeToTerminalData) {
      unsubscribe = runtime.subscribeToTerminalData(ptyId, () => {
        if (settleTimer) {
          clearTimeout(settleTimer)
        }
        settleTimer = setTimeout(finish, Math.min(POST_ESC_REPAINT_SETTLE_MS, maxWaitMs))
      })
    }
  })
  return { done, cancel }
}
