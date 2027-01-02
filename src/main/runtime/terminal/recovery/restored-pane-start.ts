// Share one main-owned restored-pane start across CLI, mobile and orchestration triggers; resume only from this workspace's stored terminal/agent.

import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { worktreeIdentityKey } from '../../../../shared/worktree/id'
import type { ResumedAgentSession } from '../../session-lifecycle/projection/agent-session-resume-claims'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { isPtyIdMintedForAnotherWorkspace } from './foreign-pane-bindings'
import type { RuntimeMobileSessionCreateTerminalResult as CreatedTerminal } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../launch/terminal-split-wait-timeout'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { PaneResumeHint } from '../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import { parseTerminalSpawnDeferral } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { errorMessage } from '#shared/errors/error-message'
import { NEWER_DAEMON_HOLD_ERROR } from '../../../../shared/terminal/daemon/newer-daemon-hold'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { paneStartFailure } from '../surface/pane-start-statuses'

export type StartedPty = Pick<CreatedTerminal, 'startupCwdFallback'> & { id: string }
export type RestoredPane = { worktreeId: string; tabId: string; leafId: string; passive?: true }

export type RestoredPaneStartPlan = {
  /** The terminal it restores from, kept so the service restores its screen or holds it. */
  sessionId?: string
}

export type PreKillPaneResumeLaunchConfig = {
  agent: AgentStatusIpcPayload['agentType']
  providerSession: AgentProviderSessionMetadata
  config: SleepingAgentLaunchConfig
}

export type PreKillPaneResume =
  | { refused: true }
  | {
      rows: readonly AgentStatusIpcPayload[]
      launchConfig?: PreKillPaneResumeLaunchConfig
    }

/** Who asked, which the start keeps: an automatic probe is refused for a slept worktree. */
export type RestoredPaneTrigger = {
  automatic?: boolean
  /** Only the start that actually resumed this conversation may continue its interrupted turn. */
  reboot?: ResumedAgentSession & { onResume: (terminal: RuntimeTerminalCreate) => void }
  /** A user's own tab open or Start; without it a stopped WSL distro holds the start. */
  wslUserAct?: true
  targetsHost?: boolean
  targetGroupId?: string
  /** A mail wake's attempt id: the resumed process launches under it. */
  launchToken?: string
  /** A layout command's start (Restart, wake, startPane): the command already ruled on a spent start. */
  byLayoutCommand?: true
  /** restartPane's start: records the replacement as this pane's window start and replaces a launch's pane rather than waiting on it. */
  trackAsWindowStart?: true
  /** A user open's client-held conversation, resumed only when the host holds no record. */
  resumeHint?: PaneResumeHint
  /** Resume facts captured before restartPane killed the old PTY (whose exit clears live hook rows). */
  preKillResume?: PreKillPaneResume
  /** Fresh agent to launch when a restarted plain-shell pane has no recorded session to resume. */
  fallbackLaunchAgent?: TuiAgent
}

export type RestoredPaneStartPorts = {
  /** The pane's stored terminal, or null for a pane main no longer holds. */
  boundPtyId: (pane: RestoredPane) => string | null | undefined
  isLive: (ptyId: string) => boolean
  isRemoving?: (pane: RestoredPane) => boolean
  /** The pane keeps a sleep or resume record: it resumes from that, whatever its last terminal did. */
  hasResumeRecord?: (pane: RestoredPane) => boolean
  /** Main shows the pane held: a newer build's terminal service may still run it. */
  isHeld?: (pane: RestoredPane, boundPtyId: string | undefined) => boolean
  /** Main retained this pane in the exited state until an explicit Restart. */
  isExited?: (pane: RestoredPane, boundPtyId: string | undefined) => boolean
  /** Shows the pane starting, before any await, so no view starts it too. */
  starting?: (pane: RestoredPane) => void
  /** Shows a start that failed, with its reason; the pane keeps what it restores from. */
  failed?: (pane: RestoredPane, error: unknown, trigger: RestoredPaneTrigger) => void
  /** A start that ended without binding or failing the pane (a closed pane) stops showing it starting. */
  startEnded?: (pane: RestoredPane) => void
  /** The pane already has a live terminal or is no longer held: clear any stale start status. */
  clearStatus?: (pane: RestoredPane) => void
  /** Starts the pane in place, resuming its recorded agent; resolves to the terminal bound to it. */
  start: (
    pane: RestoredPane,
    plan: RestoredPaneStartPlan,
    trigger: RestoredPaneTrigger
  ) => Promise<StartedPty>
}

/** A restored pane restores from its own stored terminal, never another workspace's. */
export function restoredPaneStartPlan(
  pane: RestoredPane,
  boundPtyId: string | null | undefined
): RestoredPaneStartPlan {
  return boundPtyId && !isPtyIdMintedForAnotherWorkspace(boundPtyId, pane.worktreeId)
    ? { sessionId: boundPtyId }
    : {}
}

// The leaf survives a move to another tab.
export function paneStartKey({
  worktreeId,
  leafId
}: Pick<RestoredPane, 'worktreeId' | 'leafId'>): string {
  return `${worktreeIdentityKey(worktreeId)}\0${leafId}`
}

type PaneStart = {
  result: Promise<StartedPty | null>
  replaces?: string
  automatic?: boolean
  reboot?: boolean
}

/** A failed reboot resume says nothing about the pane's next start; main still acts on a hold, a deferral or an offline bridge. */
function leavesPaneStartable(error: unknown, { reboot, automatic }: RestoredPaneTrigger): boolean {
  return (
    !!reboot &&
    paneStartFailure(error, automatic).status === 'failed' &&
    !wslBridgeOfflineRefusal(error)
  )
}

/** Every start of a main-owned pane, from any trigger: one in flight per pane; a window tab's start is not re-run once spent. */
export class PaneStarter {
  private readonly inFlight = new Map<string, PaneStart>()
  /** Each pane's last started terminal: its bind write can land after the start resolves. */
  private readonly started = new Map<string, StartedPty>()
  /** Each pane's window-tab start, by the terminal it ran: that terminal's own end spends it. */
  private readonly windowStarts = new Map<string, string>()
  /** Terminals whose process ended on its own: no close, kill, sleep, restart or daemon replacement. */
  private readonly endedOnItsOwn = new Map<string, true>()
  /** Terminals main stopped to replace: a start still yielding one no longer answers for its pane. */
  private readonly replaced = new Map<string, true>()

  constructor(private readonly ports: RestoredPaneStartPorts) {}

  /** Share concurrent starts; null when main no longer holds the pane. A competing starter's terminal still satisfies every caller. */
  ensureStarted(pane: RestoredPane, trigger: RestoredPaneTrigger = {}): Promise<StartedPty | null> {
    const key = makePaneKey(pane.tabId, pane.leafId)
    const ownerKey = paneStartKey(pane)
    const running = this.inFlight.get(ownerKey)
    if (running?.replaces) {
      return waitForReplacement(running.result)
    }
    if (running) {
      return running.result.then(
        // A layout command's start replaces a start whose terminal main stopped instead of adopting it.
        (pty) =>
          trigger.byLayoutCommand && pty && this.replaced.has(pty.id)
            ? this.ensureStarted(pane, trigger)
            : pty,
        (error: unknown) => {
          // The host put off only the automatic start, and a reboot resume has no fallback: neither rules on this caller's.
          if (
            (running.reboot && !trigger.reboot) ||
            (running.automatic &&
              !trigger.automatic &&
              parseTerminalSpawnDeferral(errorMessage(error)))
          ) {
            return this.ensureStarted(pane, trigger)
          }
          throw error
        }
      )
    }
    const bound = this.ports.boundPtyId(pane)
    if (bound === null || this.isOwnLive(pane, bound)) {
      this.started.delete(key)
      this.ports.clearStatus?.(pane)
      return Promise.resolve(bound === null ? null : { id: bound })
    }
    const started = this.started.get(key)
    // Why: until the started terminal's binding is written, the stored layout still names the old one.
    if (started && this.ports.isLive(started.id)) {
      this.ports.clearStatus?.(pane)
      return Promise.resolve(started)
    }
    // A window tab's command that ended on its own stays ended: only a layout command's ruling runs it again.
    if (!trigger.byLayoutCommand && this.isSpent(pane, bound)) {
      return Promise.resolve(null)
    }
    this.started.delete(key)
    if ((trigger.automatic || pane.passive) && this.ports.isRemoving?.(pane)) {
      return Promise.resolve(null)
    }
    // Why: only Reopen releases a hold; an automatic retry would flip the pane to starting and back.
    if (trigger.automatic && this.ports.isHeld?.(pane, bound)) {
      return Promise.reject(new Error(NEWER_DAEMON_HOLD_ERROR))
    }
    this.ports.starting?.(pane)
    const start = Promise.resolve()
      .then(() => this.ports.start(pane, restoredPaneStartPlan(pane, bound), trigger))
      .then((pty) => {
        if (pty && !this.replaced.has(pty.id)) {
          this.started.set(key, pty)
          if (trigger.trackAsWindowStart) {
            remember(this.windowStarts, key, pty.id)
          } else if (this.windowStarts.get(key) === NO_TERMINAL) {
            this.windowStarts.delete(key)
          }
        }
        return pty
      })
      .catch((error: unknown) => {
        const winner = this.ports.boundPtyId(pane)
        if (this.isOwnLive(pane, winner)) {
          this.ports.clearStatus?.(pane)
          return { id: winner }
        }
        if (winner === null) {
          this.ports.startEnded?.(pane)
        } else if (leavesPaneStartable(error, trigger)) {
          this.ports.clearStatus?.(pane)
        } else {
          this.ports.failed?.(pane, error, trigger)
        }
        throw error
      })
      .finally(() => this.finishStart(ownerKey, pane, start))
    this.inFlight.set(ownerKey, {
      result: start,
      automatic: trigger.automatic,
      reboot: !!trigger.reboot
    })
    return start
  }

  /**
   * A start that brings its own inputs (a window tab's first terminal), registered before its first
   * await so an attach can wait for it. Null while another start of the pane runs.
   */
  startWith<T>(
    pane: RestoredPane,
    run: () => Promise<T>,
    ptyIdOf: (result: T) => string | null | undefined
  ): Promise<T> | null {
    const key = makePaneKey(pane.tabId, pane.leafId)
    const ownerKey = paneStartKey(pane)
    if (this.inFlight.has(ownerKey)) {
      return null
    }
    // Published before the first await, so a view reloaded meanwhile waits rather than starting it.
    this.ports.starting?.(pane)
    const result = run()
    // A start that left no terminal on a pane main still holds (it failed) is spent as it ends; a refused tab leaves none.
    const ranWithout = (): void => {
      if (this.ports.boundPtyId(pane) !== null) {
        remember(this.windowStarts, key, NO_TERMINAL)
      }
    }
    const start: Promise<StartedPty | null> = result
      .then(
        (created) => {
          const id = ptyIdOf(created)
          if (!id) {
            ranWithout()
            return null
          }
          if (!this.replaced.has(id)) {
            this.started.set(key, { id })
            remember(this.windowStarts, key, id)
          }
          return { id }
        },
        (error: unknown) => {
          ranWithout()
          throw error
        }
      )
      .finally(() => this.finishStart(ownerKey, pane, start))
    this.inFlight.set(ownerKey, { result: start })
    start.catch(() => {})
    return result
  }

  private finishStart(key: string, pane: RestoredPane, start: PaneStart['result']): void {
    if (this.inFlight.get(key)?.result === start) {
      this.ports.startEnded?.(pane)
      this.inFlight.delete(key)
    }
  }

  hasLiveOrPendingStart(worktreeId: string, paneKey: string): boolean {
    const pane = parsePaneKey(paneKey)
    const pending = pane && this.inFlight.has(paneStartKey({ worktreeId, ...pane }))
    return Boolean(pending || this.liveStart(paneKey))
  }

  /** A replacement commits its own binding. It never consumes a window start. */
  claimReplacement(pane: RestoredPane, replaces: string): ((id?: string) => void) | undefined {
    const key = paneStartKey(pane)
    if (this.inFlight.has(key)) {
      return undefined
    }
    const { promise, resolve } = Promise.withResolvers<StartedPty | null>()
    this.inFlight.set(key, { result: promise, replaces })
    this.ports.starting?.(pane)
    return (id) => {
      this.inFlight.delete(key)
      resolve(id && !this.replaced.has(id) ? { id } : null)
      this.ports.startEnded?.(pane)
    }
  }

  replacement(worktreeId: string, paneKey: string): PaneStart | undefined {
    const pane = parsePaneKey(paneKey)
    const start = pane && this.inFlight.get(paneStartKey({ worktreeId, ...pane }))
    return start?.replaces ? start : undefined
  }

  pendingReplacement(worktreeId: string, paneKey: string, ptyId: string) {
    const start = this.replacement(worktreeId, paneKey)
    return start?.replaces === ptyId ? waitForReplacement(start.result) : undefined
  }

  pending(pane: RestoredPane): Promise<StartedPty | null> | undefined {
    const start = this.inFlight.get(paneStartKey(pane))
    return start?.replaces ? waitForReplacement(start.result) : start?.result
  }

  async settled(pane: RestoredPane) {
    const start = this.inFlight.get(paneStartKey(pane))
    if (start?.replaces) {
      return waitForReplacement(start.result)
    }
    await start?.result.catch(() => {})
    return undefined
  }

  /** The terminal the pane's last start bound, while it lives: its binding write may still trail. */
  liveStart(paneKey: string): string | undefined {
    const started = this.started.get(paneKey)
    return started && this.ports.isLive(started.id) ? started.id : undefined
  }

  /** Its process ended on its own (a close, kill, sleep, restart or daemon replacement is not that). */
  noteEndedOnItsOwn(ptyId: string): void {
    remember(this.endedOnItsOwn, ptyId, true)
  }

  /**
   * The pane's window-tab start ran its course: its terminal ended on its own, no later terminal
   * replaced it, and the pane keeps no record to resume from. Stops and replacements never spend it.
   */
  isSpent(
    pane: RestoredPane,
    bound: string | null | undefined = this.ports.boundPtyId(pane)
  ): boolean {
    if (bound !== null && this.ports.isExited?.(pane, bound)) {
      return true
    }
    const ran = this.windowStarts.get(makePaneKey(pane.tabId, pane.leafId))
    const ended =
      ran === NO_TERMINAL
        ? bound === undefined
        : ran !== undefined && this.endedOnItsOwn.has(ran) && (bound === undefined || bound === ran)
    return ended && !this.ports.hasResumeRecord?.(pane)
  }

  /** Main is stopping this terminal to replace it: a start it made no longer answers for the pane. */
  forget(ptyId: string): void {
    remember(this.replaced, ptyId, true)
    for (const [key, started] of this.started) {
      if (started.id === ptyId) {
        this.started.delete(key)
      }
    }
    for (const [key, ran] of this.windowStarts) {
      if (ran === ptyId) {
        this.windowStarts.delete(key)
      }
    }
  }

  wasReplaced(ptyId: string): boolean {
    return this.replaced.has(ptyId)
  }

  // A live terminal another workspace owns is never this pane's: it starts fresh instead.
  private isOwnLive(pane: RestoredPane, ptyId: string | null | undefined): ptyId is string {
    return (
      !!ptyId &&
      !isPtyIdMintedForAnotherWorkspace(ptyId, pane.worktreeId) &&
      this.ports.isLive(ptyId)
    )
  }
}

const MAX_REMEMBERED = 1024
/** A window-tab start that failed: it ran, with no terminal to end. */
const NO_TERMINAL = ''

/** Bounded, oldest first: these facts matter only while their pane is still open. */
function remember<V>(into: Map<string, V>, key: string, value: V): void {
  into.delete(key)
  into.set(key, value)
  for (const oldest of into.keys()) {
    if (into.size <= MAX_REMEMBERED) {
      break
    }
    into.delete(oldest)
  }
}

async function waitForReplacement(result: Promise<StartedPty | null>): Promise<StartedPty | null> {
  const settled = await withTimeoutResult(result, SPLIT_PANE_START_TIMEOUT_MS)
  if (!settled.ok) {
    throw new Error('Timed out waiting for pane replacement')
  }
  return settled.value
}
