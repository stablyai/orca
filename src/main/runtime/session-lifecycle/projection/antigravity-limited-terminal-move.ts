import type { ClaudeHostRunningSessionsMove } from '../../../../shared/agent-accounts/managed-account-types'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { AgyTerminal, LimitedAgyRecovery } from './antigravity-running-pane-move-types'

type Deps = {
  canRestart: (terminal: AgyTerminal, pane: AutomaticSwitchTerminalPane) => boolean
  isStillRunning: (ptyId: string) => boolean
  /** Picks `terminals` once earlier switches are planned, then restarts them without Continue
   *  while `wanted`. */
  restart: (terminals: () => readonly AgyTerminal[], wanted: () => boolean) => Promise<unknown>
}

const toPane = ({ limitedPaneKey: paneKey, pty, session }: AgyTerminal) =>
  paneKey ? { agent: 'antigravity' as const, paneKey, pty, session } : null

/** The usage-limited terminals recovery can continue on `to`, so a plain restart would drop that. */
export async function limitedAgyTerminals(
  { terminal: adapter }: LimitedAgyRecovery,
  terminals: readonly AgyTerminal[],
  to: string
): Promise<ReadonlySet<AgyTerminal>> {
  await adapter.warm?.()
  return new Set(
    terminals.filter((terminal) => {
      const pane = toPane(terminal)
      const source = pane ? adapter.paneAccount(pane) : undefined
      return source !== undefined && source !== to
    })
  )
}

/** Restarts the limited terminals a Restart switch left to recovery and recovery left behind. */
export class LimitedAgyTerminalMove {
  private owed: ReadonlySet<string> | undefined

  constructor(private readonly deps: Deps) {}

  /** A newer switch takes over; returns the PTY ids the last one still owed a restart. */
  supersede(): ReadonlySet<string> | undefined {
    const { owed } = this
    this.owed = undefined
    return owed
  }

  /** Adds `terminals` to what the switch did: each restarts, by recovery or once it settles. */
  leaveTo(
    { done }: LimitedAgyRecovery,
    terminals: readonly AgyTerminal[],
    moved: ClaudeHostRunningSessionsMove | undefined
  ): ClaudeHostRunningSessionsMove | undefined {
    if (terminals.length === 0) {
      return moved
    }
    const owed = new Set(terminals.map(({ pty }) => pty.ptyId))
    this.owed = owed
    const wanted = () => this.owed === owed
    const left = (t: AgyTerminal) => this.deps.isStillRunning(t.pty.ptyId) && this.canRestart(t)
    const restartLeftBehind = () =>
      this.deps.restart(() => (wanted() ? terminals.filter(left) : []), wanted)
    void done.then(restartLeftBehind, restartLeftBehind)
    const restarting = terminals.filter(this.canRestart).length
    return {
      ...moved,
      restarting: (moved?.restarting ?? 0) + restarting,
      notMoved: (moved?.notMoved ?? 0) + terminals.length - restarting
    }
  }

  /** A worker whose assignment can't follow a restart keeps its terminal. */
  private canRestart = (terminal: AgyTerminal): boolean => {
    const pane = toPane(terminal)
    return pane !== null && this.deps.canRestart(terminal, pane)
  }
}
