import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import { readFreshComposerHold } from './launched-agent-composer-readiness'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import {
  waitForWorktreeStartupDraft,
  type WorktreeStartupReadinessHost
} from '../../workspaces/startup/runtime-worktree-startup-readiness'

// Why: a paste that lands before Claude's composer mounts stays in its input, but its Enter is lost (#34580).
const SUBMIT_WAITS_FOR_LAUNCH_COMPOSER: ReadonlySet<TuiAgent> = new Set([
  'claude',
  'claude-agent-teams'
])

/** A startup dialog or hold anchor on the pane's tail or screen vetoes a ready signal. */
export function readPtyFreshComposerHold(
  pty: Pick<RuntimePtyWorktreeRecord, 'tailBuffer' | 'tailPartialLine' | 'tailPreview'> | undefined,
  screenLines: readonly string[] | null
): 'dialog' | 'starting' | null {
  return pty ? readFreshComposerHold(readTerminalWaitText(pty), screenLines) : null
}

export type FreshComposerPtyHost = {
  readiness: WorktreeStartupReadinessHost
  readHold: (ptyId: string) => 'dialog' | 'starting' | null
  readForeground: (ptyId: string, agent: TuiAgent) => Promise<LaunchedAgentForeground>
  hasIdleTitle?: (ptyId: string) => boolean
  lifecycleSignal?: (ptyId: string) => AbortSignal
}

/** An agent ready signal on one PTY with no startup dialog and no shell in front; null on timeout or stop. */
export function waitForFreshComposerOnPty(
  host: FreshComposerPtyHost,
  ptyId: string | null,
  agent: TuiAgent,
  timeoutMs: number,
  options: {
    requireComposerMarker: boolean
    stopOnDialog: boolean
    stop: AbortController
    signal?: AbortSignal
    acceptQuiet?: (ptyId: string) => boolean
  }
): Promise<string | null> {
  const { stop } = options
  const signal = options.signal ? AbortSignal.any([stop.signal, options.signal]) : stop.signal
  return waitForWorktreeStartupDraft(
    { ...host.readiness, getPtyId: () => ptyId },
    ptyId ?? '',
    agent,
    {
      timeoutMs,
      requireComposerMarker: options.requireComposerMarker,
      // Every caller pastes and then presses Enter: a worker brief, a launch prompt or a send.
      submit: true,
      signal,
      acceptQuiet: options.acceptQuiet,
      isShellInFront: async (ownerPtyId) =>
        (await host.readForeground(ownerPtyId, agent)) === 'shell',
      accept: (readyPtyId) => {
        const hold = host.readHold(readyPtyId)
        if (hold === 'dialog' && options.stopOnDialog) {
          stop.abort()
        }
        return hold === null
      }
    }
  )
}

/** Watched from launch: the replay buffer loses the startup marker on a busy pane, so a send cannot check it later. */
export function watchLaunchComposer(
  watches: Map<string, Promise<boolean>>,
  host: FreshComposerPtyHost,
  ptyId: string,
  agent: TuiAgent | null
): void {
  // A new launch on a reused PTY id replaces its predecessor's watch.
  if (!agent || !SUBMIT_WAITS_FOR_LAUNCH_COMPOSER.has(agent)) {
    return
  }
  const stop = new AbortController()
  const ready = waitForFreshComposerOnPty(host, ptyId, agent, 0, {
    requireComposerMarker: false,
    stopOnDialog: false,
    stop,
    signal: host.lifecycleSignal?.(ptyId),
    acceptQuiet: (id) => host.hasIdleTitle?.(id) ?? false
  }).then(
    (readyPtyId) => readyPtyId !== null,
    () => false
  )
  watches.set(ptyId, ready)
  void ready.then(() => {
    if (watches.get(ptyId) === ready) {
      watches.delete(ptyId)
    }
  })
}
