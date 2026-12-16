import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { KeyedDeadlines } from '../../../../shared/collections/keyed-deadlines'
import type { AccountSwitchSettings } from '../../../providers/accounts/automatic-account-switch'
import type {
  AutomaticSwitchAdapter as Adapter,
  AutomaticSwitchProvider as Provider,
  AutomaticSwitchTerminalLimit as Limit,
  AutomaticSwitchTerminalPane as Pane
} from '../../../providers/accounts/automatic-switch-adapter'
import { watchLimitSignIn, watchLimitUsage } from './terminal-limit-availability'
import {
  limitProjector,
  limitScope,
  scopeProvider,
  type LimitScope
} from './terminal-limit-eligibility'
import {
  settleTerminalOutcomeKey,
  matchesTerminalStop,
  syncTerminalStopObservation,
  type TerminalOutcomeEntry
} from './terminal-outcome-tracking'
import type { TerminalUsageLimitDeps } from './terminal-usage-limit-detect'

type Scope = {
  panes: Set<WaitingStop>
  waiting: Set<WaitingStop>
  tuple: ReturnType<ReturnType<typeof limitProjector>>['tuple']
  changeVersion: number
  next: number
  revision?: number
}

export type WaitingStop = {
  scope: LimitScope
  entry: TerminalOutcomeEntry
  row: AgentStatusIpcPayload
  limit: Limit
  pane?: Pane | null
  reset?: number
  token: object
  startedVersion: number
  active?: boolean
  pending?: boolean
}

const setTimer = (run: () => void, delay: number) => {
  const timer = setTimeout(run, delay).unref()
  return { cancel: () => clearTimeout(timer) }
}

export class TerminalWaitingQueue {
  private readonly scopes = new Map<LimitScope, Scope>()
  private readonly panes = new Map<string, WaitingStop>()
  private readonly ptys = new Map<string, WaitingStop>()
  private readonly deadlines = new KeyedDeadlines()
  private timer?: { at: number; cancel: () => void }
  private unwatchUsage?: () => void
  private unwatchSignIn?: () => void
  settings: () => Partial<AccountSwitchSettings> = () => ({})

  constructor(
    private readonly outcomes: Map<string, TerminalOutcomeEntry>,
    private readonly settled: Set<string>,
    private readonly deps: TerminalUsageLimitDeps,
    private readonly onWake: (stop: WaitingStop, adapter: Adapter) => Promise<unknown>
  ) {}

  begin(
    row: AgentStatusIpcPayload,
    adapter: Adapter,
    limit: Limit,
    entry: TerminalOutcomeEntry
  ): WaitingStop {
    const scope = limitScope(adapter.provider, row.model, limit.group)
    let state = this.scopes.get(scope)
    if (!state) {
      state = { panes: new Set(), waiting: new Set(), tuple: [], changeVersion: 0, next: Infinity }
      this.scopes.set(scope, state)
      this.unwatchUsage ??= watchLimitUsage(this.deps.usageService?.(), this.refresh)
      if (adapter.provider === 'antigravity') {
        this.unwatchSignIn ??= watchLimitSignIn(this.refresh)
      }
      this.refresh(new Set([adapter.provider]))
    }
    const reset = Math.ceil(limit.resetsAt ?? Number.NaN)
    const stop: WaitingStop = {
      scope,
      row,
      limit,
      entry,
      token: {},
      active: true,
      startedVersion: state.changeVersion,
      reset: Number.isFinite(reset) && reset > this.deps.now() ? reset : undefined
    }
    this.panes.set(row.paneKey, stop)
    state.panes.add(stop)
    this.bindPane(stop, adapter.terminal?.paneForKey?.(row.paneKey))
    void entry.promise.then(() => this.finish(stop))
    return stop
  }

  current(stop: WaitingStop): boolean {
    const { paneKey } = stop.row
    return this.panes.get(paneKey) === stop && !stop.entry.superseded
  }

  bindPane(stop: WaitingStop, pane: WaitingStop['pane']): void {
    if (pane && !stop.pane) {
      stop.pane = { ...pane, pty: { ...pane.pty } }
      this.ptys.set(pane.pty.ptyId, stop)
    }
  }

  retain(stop: WaitingStop): void {
    if (!this.current(stop)) {
      return
    }
    const { entry, scope, reset, row } = stop
    const state = this.scopes.get(scope)!
    const now = this.deps.now()
    if (state.next <= now || state.revision !== this.deps.usageService?.()?.cachedUsageRevision()) {
      this.refresh(new Set([scopeProvider(scope)]))
    }
    if (entry.waiting || !this.current(stop)) {
      return
    }
    entry.waiting = stop
    state.waiting.add(stop)
    this.settled.delete(row.paneKey)
    if (reset !== undefined && reset > now) {
      this.deadlines.set(`p:${row.paneKey}`, reset)
    }
    stop.pending ||= state.changeVersion !== stop.startedVersion || (reset ?? Infinity) <= now
    this.arm()
  }

  private finish(stop: WaitingStop): void {
    stop.active = false
    if (stop.entry.waiting !== stop) {
      this.remove(stop)
    } else if (stop.pending) {
      this.wake(stop)
    }
  }

  retryWarm(stop: WaitingStop, token: object): void {
    if (stop.token === token && stop.entry.waiting === stop) {
      this.wake(stop)
    }
  }

  observe(change: AgentPaneChange): void {
    const stop = change.kind === 'observed' ? this.panes.get(change.paneKey) : undefined
    if (
      change.kind === 'observed' &&
      stop?.entry.waiting &&
      !syncTerminalStopObservation(stop, this.deps, change.phase)
    ) {
      this.sync(change.paneKey, null)
    }
  }

  sync(paneKey: string, row: AgentStatusIpcPayload | null): void {
    const stop = this.panes.get(paneKey)
    if (stop && !matchesTerminalStop(stop, row)) {
      stop.entry.superseded = true
      this.remove(stop)
    }
  }

  retire(pty: string): void {
    this.remove(this.ptys.get(pty))
  }

  clearAll(): void {
    this.deadlines.clear()
    for (const stop of this.panes.values()) {
      this.remove(stop)
    }
  }

  remove(stop: WaitingStop | undefined): void {
    if (!stop) {
      return
    }
    const { row, scope, pane, entry } = stop
    const { paneKey } = row
    if (this.panes.get(paneKey) === stop) {
      delete entry.waiting
      this.panes.delete(paneKey)
      if (pane && this.ptys.get(pane.pty.ptyId) === stop) {
        this.ptys.delete(pane.pty.ptyId)
      }
      this.deadlines.delete(`p:${paneKey}`)
      const state = this.scopes.get(scope)!
      state.panes.delete(stop)
      state.waiting.delete(stop)
      if (!state.panes.size) {
        this.scopes.delete(scope)
        this.deadlines.delete(`s:${scope}`)
        if (
          this.unwatchSignIn &&
          ![...this.scopes.keys()].some((key) => scopeProvider(key) === 'antigravity')
        ) {
          this.unwatchSignIn()
          this.unwatchSignIn = undefined
        }
        if (!this.scopes.size) {
          this.unwatchUsage?.()
          this.unwatchUsage = undefined
        }
      }
      this.arm()
    }
    if (!stop.active) {
      settleTerminalOutcomeKey(this.outcomes, this.settled, paneKey, entry.promise)
    }
  }

  refresh = (providers?: ReadonlySet<Provider>, exclude?: string): void => {
    if (!this.scopes.size) {
      return
    }
    const now = this.deps.now()
    const wakes = new Set<WaitingStop>()
    const due = new Set(this.deadlines.takeDue(now + 1))
    for (const key of due) {
      const stop = key.startsWith('p:') && this.panes.get(key.slice(2))
      if (stop) {
        wakes.add(stop)
      }
    }
    const usage = this.deps.usageService?.()
    let project: ReturnType<typeof limitProjector> | undefined
    for (const [scope, state] of this.scopes) {
      const key = `s:${scope}`
      const provider = scopeProvider(scope)
      if (!due.has(key) && providers && !providers.has(provider)) {
        continue
      }
      const adapter = this.deps.adapters().get(provider)
      if (!adapter?.terminal?.resumes) {
        state.panes.forEach((stop) => this.remove(stop))
        continue
      }
      project ??= limitProjector(this.settings(), usage, now)
      const { tuple, next } = project(scope, adapter)
      state.revision = usage?.cachedUsageRevision()
      const at = Math.ceil(next)
      if (state.next !== at || due.has(key)) {
        state.next = at
        this.deadlines.set(key, Number.isFinite(at) && at > now ? at : undefined)
      }
      if (
        tuple.length !== state.tuple.length ||
        tuple.some((value, i) => value !== state.tuple[i])
      ) {
        state.tuple = tuple
        state.changeVersion++
        for (const stop of state.waiting) {
          if (stop.row.paneKey !== exclude) {
            wakes.add(stop)
          }
        }
      }
    }
    this.arm()
    wakes.forEach((stop) => this.wake(stop))
  }

  private wake(stop: WaitingStop): void {
    if (!this.current(stop)) {
      return
    }
    const adapter = this.deps.adapters().get(scopeProvider(stop.scope))
    if (!adapter?.terminal?.resumes) {
      this.remove(stop)
      return
    }
    if (stop.active) {
      stop.pending = true
      return
    }
    stop.active = true
    stop.pending = false
    stop.token = {}
    void this.onWake(stop, adapter)
      .catch((error: unknown) =>
        console.warn('[runtime] waiting terminal wake failed', { paneKey: stop.row.paneKey, error })
      )
      .finally(() => this.finish(stop))
  }

  private arm(): void {
    const at = this.deadlines.next
    if (at === (this.timer?.at ?? Infinity)) {
      return
    }
    this.timer?.cancel()
    this.timer = undefined
    if (Number.isFinite(at)) {
      const timer = (this.deps.setTimer ?? setTimer)(
        () => {
          if (this.timer === handle) {
            this.timer = undefined
            this.refresh(new Set())
          }
        },
        Math.min(2_147_483_647, Math.max(1, at - this.deps.now()))
      )
      const handle = { at, cancel: timer.cancel }
      this.timer = handle
    }
  }
}
