import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  pruneSettledTerminalOutcomes,
  settleTerminalOutcomeKey,
  terminalRowTurnEndedAt,
  type TerminalOutcomeEntry
} from './terminal-outcome-tracking'
import type { TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'

export type TerminalWaitingStop = {
  provider: AutomaticSwitchProvider
  row: AgentStatusIpcPayload
  limit: AutomaticSwitchTerminalLimit
  ptyId: string
  incarnationId: string | null | undefined
  nextDueAt: number | null
}

function earliestReliableTerminalResetAt(
  limit: AutomaticSwitchTerminalLimit,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number,
  targetHold?: number | null
): number | null {
  let earliest: number | null = null
  for (const at of [limit.resetsAt, targetHold, ...Object.values(cooldowns ?? {})]) {
    if (typeof at === 'number' && Number.isFinite(at) && at > now) {
      earliest = earliest === null ? at : Math.min(earliest, at)
    }
  }
  return earliest
}

const MAX_TIMEOUT_MS = 2_147_483_647

const defaultSetTimer = (run: () => void, delayMs: number): { cancel: () => void } => {
  const t = setTimeout(run, Math.min(MAX_TIMEOUT_MS, Math.max(1, delayMs)))
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

/** Tracks waiting limited panes indexed by provider with one shared earliest-reset timer. */
export class TerminalWaitingQueue {
  private readonly byProvider = new Map<AutomaticSwitchProvider, Set<string>>()
  private readonly byPtyId = new Map<string, string>()
  private readonly inFlightPanes = new Set<string>()
  private readonly pendingRewakePanes = new Set<string>()
  private readonly disposers: (() => void)[] = []
  private wakeTimer: { cancel: () => void; dueAt: number } | null = null

  constructor(
    private readonly outcomeByPane: Map<string, TerminalOutcomeEntry>,
    private readonly deps: Pick<
      TerminalUsageLimitDeps,
      | 'isSwitchingEnabled'
      | 'adapters'
      | 'phaseOf'
      | 'readHookRow'
      | 'readCooldowns'
      | 'setTimer'
      | 'now'
    >,
    private readonly onWake: (
      w: TerminalWaitingStop,
      adapter: AutomaticSwitchAdapter,
      entry: TerminalOutcomeEntry
    ) => Promise<unknown>,
    private readonly settledOutcomeKeys: Set<string>
  ) {}

  registerDisposer(dispose: () => void): void {
    this.disposers.push(dispose)
  }

  disposeAll(): void {
    this.disposers.splice(0).forEach((fn) => fn())
    this.clearAll()
  }

  get hasWaiting(): boolean {
    return this.byProvider.size > 0
  }

  retain(
    entry: TerminalOutcomeEntry,
    adapter: AutomaticSwitchAdapter,
    pane: AutomaticSwitchTerminalPane,
    row: AgentStatusIpcPayload,
    limit: AutomaticSwitchTerminalLimit,
    targetHold?: number | null
  ): void {
    if (entry.waiting && entry.waiting.ptyId !== pane.pty.ptyId) {
      this.byPtyId.delete(entry.waiting.ptyId)
    }
    entry.waiting = {
      provider: adapter.provider,
      row,
      limit,
      ptyId: pane.pty.ptyId,
      incarnationId: pane.pty.incarnationId,
      nextDueAt: earliestReliableTerminalResetAt(
        limit,
        this.deps.readCooldowns(adapter.provider),
        this.deps.now(),
        targetHold
      )
    }
    this.byPtyId.set(pane.pty.ptyId, pane.paneKey)
    const set = this.byProvider.get(adapter.provider) ?? new Set<string>()
    set.add(pane.paneKey)
    this.byProvider.set(adapter.provider, set)
    this.reschedule()
  }

  syncRow(paneKey: string, row: AgentStatusIpcPayload | null): void {
    const existing = this.outcomeByPane.get(paneKey)?.waiting
    if (!existing || !row || existing.row === row) {
      return
    }
    if (terminalRowTurnEndedAt(existing.row) === terminalRowTurnEndedAt(row)) {
      existing.row = row
    } else {
      this.clear(paneKey)
    }
  }

  clearByPtyId(ptyId: string): void {
    const paneKey = this.byPtyId.get(ptyId)
    if (paneKey !== undefined) {
      this.clear(paneKey)
    }
  }

  clear(paneKey: string): void {
    const entry = this.outcomeByPane.get(paneKey)
    if (!entry?.waiting) {
      return
    }
    const { provider, ptyId } = entry.waiting
    delete entry.waiting
    this.byPtyId.delete(ptyId)
    this.pendingRewakePanes.delete(paneKey)
    const set = this.byProvider.get(provider)
    set?.delete(paneKey)
    if (set?.size === 0) {
      this.byProvider.delete(provider)
    }
    pruneSettledTerminalOutcomes(this.outcomeByPane, this.settledOutcomeKeys)
    this.reschedule()
  }

  clearAll(): void {
    for (const set of this.byProvider.values()) {
      for (const paneKey of set) {
        delete this.outcomeByPane.get(paneKey)?.waiting
      }
    }
    this.byProvider.clear()
    this.byPtyId.clear()
    this.pendingRewakePanes.clear()
    this.wakeTimer?.cancel()
    this.wakeTimer = null
    pruneSettledTerminalOutcomes(this.outcomeByPane, this.settledOutcomeKeys)
  }

  wakeProviders(providers?: Iterable<AutomaticSwitchProvider>, excludePaneKey?: string): void {
    const targets = providers ? Array.from(providers) : Array.from(this.byProvider.keys())
    for (const p of targets) {
      for (const key of Array.from(this.byProvider.get(p) ?? [])) {
        if (key !== excludePaneKey) {
          this.wakePane(key)
        }
      }
    }
  }

  private wakePane(paneKey: string): void {
    const entry = this.outcomeByPane.get(paneKey)
    const w = entry?.waiting
    if (!w || entry.superseded || !this.deps.isSwitchingEnabled()) {
      return
    }
    if (this.inFlightPanes.has(paneKey)) {
      this.pendingRewakePanes.add(paneKey)
      return
    }
    const adapter = this.deps.adapters().get(w.provider)
    const terminal = adapter?.terminal
    const after = adapter?.after() ?? Infinity
    const cur = terminal?.paneForKey?.(paneKey)
    if (
      !adapter ||
      !terminal ||
      !terminal.resumes ||
      cur?.cannotFollow ||
      !Number.isFinite(after) ||
      terminalRowTurnEndedAt(w.row) <= after ||
      !isAgentPaneIdlePhase(this.deps.phaseOf(paneKey)) ||
      this.deps.readHookRow(paneKey)?.stateStartedAt !== w.row.stateStartedAt ||
      (terminal.paneForKey &&
        (cur?.pty.ptyId !== w.ptyId || cur?.pty.incarnationId !== w.incarnationId))
    ) {
      this.clear(paneKey)
      return
    }
    this.inFlightPanes.add(paneKey)
    this.settledOutcomeKeys.delete(paneKey)
    void this.onWake(w, adapter, entry)
      .catch((error: unknown) =>
        console.warn('[runtime] waiting terminal wake failed', { paneKey, error })
      )
      .finally(() => {
        this.inFlightPanes.delete(paneKey)
        settleTerminalOutcomeKey(
          this.outcomeByPane,
          this.settledOutcomeKeys,
          paneKey,
          entry.promise
        )
        if (this.pendingRewakePanes.delete(paneKey) && this.outcomeByPane.get(paneKey)?.waiting) {
          this.wakePane(paneKey)
        }
        this.reschedule()
      })
  }

  private reschedule(): void {
    let minDue: number | null = null
    for (const set of this.byProvider.values()) {
      for (const paneKey of set) {
        if (this.inFlightPanes.has(paneKey)) {
          continue
        }
        const due = this.outcomeByPane.get(paneKey)?.waiting?.nextDueAt ?? null
        if (due !== null && (minDue === null || due < minDue)) {
          minDue = due
        }
      }
    }
    if (minDue === null) {
      this.wakeTimer?.cancel()
      this.wakeTimer = null
      return
    }
    if (this.wakeTimer?.dueAt === minDue) {
      return
    }
    this.wakeTimer?.cancel()
    const dueAt = minDue
    const delayMs = Math.min(MAX_TIMEOUT_MS, Math.max(1, minDue - this.deps.now()))
    const handle = (this.deps.setTimer ?? defaultSetTimer)(() => {
      if (this.wakeTimer?.dueAt === dueAt) {
        this.wakeTimer = null
      }
      const now = this.deps.now()
      for (const set of Array.from(this.byProvider.values())) {
        for (const key of Array.from(set)) {
          const w = this.outcomeByPane.get(key)?.waiting
          if (w && w.nextDueAt !== null && w.nextDueAt <= now) {
            // Consume this due timestamp once so an in-flight or non-retained wake never spins.
            w.nextDueAt = null
            this.wakePane(key)
          }
        }
      }
      this.reschedule()
    }, delayMs)
    this.wakeTimer = { cancel: handle.cancel, dueAt }
  }
}
