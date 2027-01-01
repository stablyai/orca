import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveDraftPasteReadyTimeoutMs } from '#shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import type { LaunchedAgentForeground } from './launched-agent-foreground-verdict'
import { readFreshComposerHold } from './launched-agent-composer-readiness'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { AgentPromptBlockedError } from '../input/agent-prompt-permission-hold'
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
  readLines: () => readonly string[] | null,
  writeChain?: Promise<void>
): 'dialog' | 'starting' | null | Promise<'dialog' | 'starting' | null> {
  const read = () => (pty ? readFreshComposerHold(readTerminalWaitText(pty), readLines()) : null)
  const hold = read()
  // A dialog erased in the same chunk as a ready signal can linger on the unawaited screen grid.
  return hold === 'dialog' && writeChain ? writeChain.then(read) : hold
}

export type FreshComposerPtyHost = {
  readiness: WorktreeStartupReadinessHost
  readHold: (ptyId: string) => 'dialog' | 'starting' | null | Promise<'dialog' | 'starting' | null>
  readForeground: (ptyId: string, agent: TuiAgent) => Promise<LaunchedAgentForeground>
  /** `agent` only when `agent` itself is in front. */
  readNamedForeground: (ptyId: string, agent: TuiAgent) => Promise<LaunchedAgentForeground>
  showsReadySign: (ptyId: string) => boolean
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
      accept: async (readyPtyId) => {
        const hold = await host.readHold(readyPtyId)
        if (hold === 'dialog' && options.stopOnDialog) {
          stop.abort()
        }
        return hold === null
      }
    }
  )
}

export type LaunchComposerWatch = { admit(isKey: boolean): Promise<boolean>; cancel(): void }

/** Watched from launch: the replay buffer loses the startup marker on a busy pane, so a send cannot check it later. */
export function watchLaunchComposer(
  watches: Map<string, LaunchComposerWatch>,
  host: FreshComposerPtyHost,
  ptyId: string,
  agent: TuiAgent | null
): void {
  if (!agent || !SUBMIT_WAITS_FOR_LAUNCH_COMPOSER.has(agent)) {
    return
  }
  // A new launch on a reused PTY id replaces its predecessor's watch.
  watches.get(ptyId)?.cancel()
  watches.delete(ptyId)
  const stop = new AbortController()
  const ready = waitForFreshComposerOnPty(
    host,
    ptyId,
    agent,
    resolveDraftPasteReadyTimeoutMs(agent),
    { requireComposerMarker: false, stopOnDialog: true, stop }
  ).then(
    // A startup dialog stops the watch: it takes the next input, so sends reach it as before.
    (readyPtyId) => readyPtyId !== null || stop.signal.aborted,
    () => false
  )
  let settled = false
  const drop = () => watches.get(ptyId) === watch && watches.delete(ptyId)
  const blocked = async () =>
    !host.showsReadySign(ptyId) && (await host.readHold(ptyId)) === 'dialog'
  const watch: LaunchComposerWatch = {
    cancel: () => stop.abort(),
    admit: async (isKey) => {
      if (
        !host.showsReadySign(ptyId) &&
        (await host.readHold(ptyId)) !== 'dialog' &&
        !settled &&
        !(await ready) &&
        (await host.readForeground(ptyId, agent)) === 'shell'
      ) {
        return false
      }
      if (isKey) {
        return true
      }
      if (
        (await blocked()) &&
        (await host.readNamedForeground(ptyId, agent)) === 'agent' &&
        (await blocked())
      ) {
        throw new AgentPromptBlockedError('screen')
      }
      stop.abort()
      drop()
      return true
    }
  }
  watches.set(ptyId, watch)
  void ready.then(async () => {
    settled = true
    return !(await blocked()) && drop()
  })
}
