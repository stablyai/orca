import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveDraftPasteReadyTimeoutMs } from '#shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import { readFreshComposerHold } from './launched-agent-composer-readiness'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { AgentPromptBlockedError } from '../input/agent-prompt-permission-hold'
import { waitForAgentPromptDelay } from '../input/agent-prompt-signals'
import { failOnLaunchedAgentExit, type LaunchedAgentExitRuntime } from './launched-agent-exit-watch'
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
  /** `agent` only when `agent` itself is in front. */
  readNamedForeground: (ptyId: string, agent: TuiAgent) => Promise<LaunchedAgentForeground>
  showsReadySign: (ptyId: string) => boolean
  runtime: LaunchedAgentExitRuntime
}

/** An agent ready signal on one PTY with no startup dialog and no shell in front; null on timeout or stop. */
export function waitForFreshComposerOnPty(
  host: FreshComposerPtyHost,
  ptyId: string | null,
  agent: TuiAgent,
  timeoutMs: number,
  options: { requireComposerMarker: boolean; stopOnDialog: boolean; stop: AbortController }
): Promise<string | null> {
  const { stop } = options
  return waitForWorktreeStartupDraft(
    { ...host.readiness, getPtyId: () => ptyId },
    ptyId ?? '',
    agent,
    {
      timeoutMs,
      requireComposerMarker: options.requireComposerMarker,
      // Every caller pastes and then presses Enter: a worker brief, a launch prompt or a send.
      submit: true,
      signal: stop.signal,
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

export type LaunchComposerWatch = NonNullable<ReturnType<typeof watchLaunchComposer>>

/** Watched from launch: the replay buffer loses the startup marker on a busy pane, so a send cannot check it later. */
export function watchLaunchComposer(
  host: FreshComposerPtyHost,
  ptyId: string,
  agent: TuiAgent | null
) {
  if (!agent || !SUBMIT_WAITS_FOR_LAUNCH_COMPOSER.has(agent)) {
    return null
  }
  const stop = new AbortController()
  const keysReady = waitForFreshComposerOnPty(
    host,
    ptyId,
    agent,
    resolveDraftPasteReadyTimeoutMs(agent),
    { requireComposerMarker: false, stopOnDialog: true, stop }
  ).then(
    // A startup dialog stops this wait: it takes the next key, so keys reach it as before.
    (readyPtyId) => readyPtyId !== null || stop.signal.aborted,
    () => false
  )
  const ended = new AbortController()
  const end = (): void => ended.abort()
  const unproven = (): boolean => !ended.signal.aborted && !host.showsReadySign(ptyId)
  const admit = async (): Promise<void> => {
    if (unproven() && host.readHold(ptyId) !== 'dialog') {
      const waitMs = resolveDraftPasteReadyTimeoutMs(agent)
      await waitForAgentPromptDelay(waitMs, ended.signal).catch(() => {})
    }
    // An unreadable foreground (WSL, SSH to Windows) lets it in, or a plain shell could stay shut for good.
    if (unproven() && (await host.readNamedForeground(ptyId, agent)) === 'agent' && unproven()) {
      throw new AgentPromptBlockedError('screen')
    }
    end()
  }
  // Ends at the agent's own input box or its exit. Nothing vetoes the box: it may not be drawn again.
  const box = { timeoutMs: Infinity, requireComposerMarker: true, submit: true }
  const readiness = { ...host.readiness, getPtyId: () => ptyId }
  void failOnLaunchedAgentExit(host.runtime, ptyId, agent, ended.signal, (signal) =>
    waitForWorktreeStartupDraft(readiness, ptyId, agent, { ...box, signal })
  ).then(end, end)
  return { keysReady, admit, ended }
}
