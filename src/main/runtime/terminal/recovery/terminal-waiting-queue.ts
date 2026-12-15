import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import {
  earliestReliableTerminalResetAt,
  terminalRowTurnEndedAt,
  type TerminalOutcomeEntry,
  type TerminalWaitingStop
} from './terminal-outcome-tracking'
import type { TerminalUsageLimitDeps } from './terminal-usage-limit-detect'
import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'

const MAX_TIMEOUT_MS = 2_147_483_647

const defaultSetTimer = (run: () => void, delayMs: number): { cancel: () => void } => {
  const t = setTimeout(run, Math.min(MAX_TIMEOUT_MS, Math.max(1, delayMs)))
  t.unref?.()
  return { cancel: () => clearTimeout(t) }
}

const PROVIDER_KEYS: readonly (readonly [AutomaticSwitchProvider, readonly string[]])[] = [
  [
    'claude',
    [
      'activeClaudeManagedAccountId',
      'activeClaudeManagedAccountIdsByRuntime',
      'claudeManagedAccounts',
      'pausedClaudeAccountIds'
    ]
  ],
  [
    'codex',
    [
      'activeCodexManagedAccountId',
      'activeCodexManagedAccountIdsByRuntime',
      'codexManagedAccounts',
      'pausedCodexAccountIds'
    ]
  ],
  ['antigravity', ['antigravityChatAuth', 'pausedAntigravityAccountIds']]
]

export function subscribeTerminalLimitAvailability(
  store: {
    onSettingsChanged?: (listener: (updates: Readonly<Record<string, unknown>>) => void) => unknown
  },
  agySelection: { onChanged: (listener: (committed: () => boolean) => void) => unknown },
  limit: {
    notifyAvailabilityChanged: (providers?: Iterable<AutomaticSwitchProvider>) => void
    registerDisposer?: (dispose: () => void) => void
  },
  mover: { clearHolderSnapshots: () => void }
): () => void {
  const unsubSettings = store.onSettingsChanged?.((updates) => {
    if ('automaticAccountSwitching' in updates && updates.automaticAccountSwitching !== true) {
      mover.clearHolderSnapshots()
    }
    if (
      'automaticAccountSwitching' in updates ||
      'accountCooldowns' in updates ||
      'automaticAccountSwitchFloors' in updates
    ) {
      limit.notifyAvailabilityChanged()
      return
    }
    const changed = PROVIDER_KEYS.filter(([, keys]) => keys.some((k) => k in updates)).map(
      ([p]) => p
    )
    if (changed.length > 0) {
      limit.notifyAvailabilityChanged(changed)
    }
  })
  const unsubAgy = agySelection.onChanged((committed) =>
    committed() ? limit.notifyAvailabilityChanged(['antigravity']) : undefined
  )
  const dispose = () => {
    ;(typeof unsubSettings === 'function' ? unsubSettings : () => {})()
    ;(typeof unsubAgy === 'function' ? unsubAgy : () => {})()
  }
  limit.registerDisposer?.(dispose)
  return dispose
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
      adapter: AutomaticSwitchAdapter
    ) => Promise<void>,
    private readonly onCleared?: () => void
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

  retainIfEligible(
    adapter: AutomaticSwitchAdapter,
    pane: AutomaticSwitchTerminalPane,
    row: AgentStatusIpcPayload,
    limit: AutomaticSwitchTerminalLimit,
    account: string | null,
    turnEndedAt: number
  ): void {
    const after = adapter.after()
    if (!Number.isFinite(after) || turnEndedAt <= after) {
      this.clear(pane.paneKey)
      return
    }
    const entry = this.outcomeByPane.get(pane.paneKey)
    if (!entry || entry.stateStartedAt !== row.stateStartedAt || entry.superseded) {
      return
    }
    if (entry.waiting && entry.waiting.ptyId !== pane.pty.ptyId) {
      this.byPtyId.delete(entry.waiting.ptyId)
    }
    entry.waiting = {
      provider: adapter.provider,
      paneKey: pane.paneKey,
      row,
      limit,
      ptyId: pane.pty.ptyId,
      incarnationId: pane.pty.incarnationId,
      account,
      nextDueAt: earliestReliableTerminalResetAt(
        limit,
        this.deps.readCooldowns(adapter.provider),
        this.deps.now()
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
    if (!existing || !row || existing.row.stateStartedAt === row.stateStartedAt) {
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
    this.onCleared?.()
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
    this.onCleared?.()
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
    void this.onWake(w, adapter)
      .catch((error: unknown) =>
        console.warn('[runtime] waiting terminal wake failed', { paneKey, error })
      )
      .finally(() => {
        this.inFlightPanes.delete(paneKey)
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
