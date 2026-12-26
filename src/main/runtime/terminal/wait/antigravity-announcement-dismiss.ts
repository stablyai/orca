import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { hasAntigravityAnnouncementBanner } from './antigravity-readiness-screen'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'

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
      agent: TuiAgent
    ) => Promise<LaunchedAgentForeground>
  }

export function canDismissStartupNotice(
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
    !canDismissStartupNotice(runtime)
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

type StartupNoticeDismissArgs = {
  runtime: AntigravityAnnouncementDismissRuntime
  handle: string
  ptyId: string | null
  initialResult: RuntimeTerminalWait
  deadline: number
  signal?: AbortSignal
  waitAgain: (remainingMs: number) => Promise<RuntimeTerminalWait>
}

/** Dismiss stacked Antigravity startup announcement cards (`esc to dismiss`) on a fresh worker launch before typing its brief. */
export function dismissAntigravityAnnouncementBanners(
  args: StartupNoticeDismissArgs
): Promise<RuntimeTerminalWait> {
  return dismissStartupNotices({
    ...args,
    agent: 'antigravity',
    shows: hasAntigravityAnnouncementBanner,
    settled: (result) => result.satisfied || result.blockedReason !== 'agent-startup-menu-prompt'
  })
}

/** Closes, with Esc, startup notices an agent draws over its composer, re-waiting for readiness after each,
 *  so a brief is never typed under one. Stops when none is on screen or `settled` accepts a re-wait. */
export async function dismissStartupNotices(
  args: StartupNoticeDismissArgs & {
    agent: TuiAgent
    shows: (screenLines: readonly string[]) => boolean
    settled: (result: RuntimeTerminalWait) => boolean
  }
): Promise<RuntimeTerminalWait> {
  const { runtime, handle, ptyId, deadline, signal } = args
  let result = args.initialResult
  for (let attempt = 0; attempt < MAX_ANNOUNCEMENT_DISMISS_ATTEMPTS; attempt += 1) {
    if (signal?.aborted || deadline - Date.now() <= 0) {
      return result
    }
    const screen = await Promise.resolve()
      .then(() => runtime.readTerminal(handle, { screen: true }))
      .catch(() => null)
    if (!screen || screen.draft || !args.shows(screen.tail)) {
      return result
    }
    if (
      ptyId &&
      runtime.readLaunchedAgentForeground &&
      (await runtime.readLaunchedAgentForeground(ptyId, args.agent).catch(() => null)) === 'shell'
    ) {
      return result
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
    if (args.settled(result)) {
      return result
    }
  }
  return result
}

export function waitForOutputOrDelay(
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
