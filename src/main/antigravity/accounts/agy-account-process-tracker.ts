import { UNNAMED_LOGIN } from '../login/agy-login-key'
const NONE = ''
const EMPTY_DRIFT: ReadonlyMap<string, number> = new Map()
export type TrackedAgyProcess = { onExit(listener: () => void): void }
export class AgyAccountProcessTracker {
  private savedIds = new Set<string>()
  private readonly removedIds = new Set<string>()
  private readonly processes = new Map<TrackedAgyProcess, { key: string; tentative: boolean }>()
  private readonly confirmedCounts = new Map<string, number>()
  private readonly unconfirmedCounts = new Map<string, number>()
  private driftingAccounts = new Map<string, number>()
  private pendingSwitch: { target: string | null; drifted: Map<string, number> } | null = null
  private driftGen = 0
  hasProcesses = (): boolean => this.processes.size > 0
  hasProcess = (p: TrackedAgyProcess): boolean => this.processes.has(p)
  hasSavedId = (id: string): boolean => this.savedIds.has(id)
  accountOf = (proc: TrackedAgyProcess): string | undefined => {
    const entry = this.processes.get(proc)
    return entry && !entry.tentative && this.isNamed(entry.key) ? entry.key : undefined
  }
  driftGeneration = (): number => this.driftGen
  hasTrackedProcess = (k: string): boolean =>
    (this.confirmedCounts.get(k) ?? 0) + (this.unconfirmedCounts.get(k) ?? 0) > 0
  otherAccountRunning = (sel: string | null): boolean =>
    [...this.confirmedCounts.keys(), ...this.unconfirmedCounts.keys()].some((k) => k !== sel)
  beginSwitch = (target: string | null) => {
    const openedAt = this.driftGen
    const active = { target, drifted: new Map<string, number>() }
    this.pendingSwitch = active
    return {
      confirmReadback: (at = openedAt) =>
        this.pendingSwitch === active &&
        active.drifted.forEach((g, k) => g <= at && active.drifted.delete(k)),
      end: () => {
        if (this.pendingSwitch === active) {
          this.pendingSwitch = null
        }
      }
    }
  }
  matchesMoveFrom = (account: string, from: string): boolean =>
    account === from || (from === NONE && this.removedIds.has(account))
  terminalAccountIdForMove = (account: string, from: string | null): string | null =>
    account === NONE || (from === null && this.removedIds.has(account)) ? null : account
  syncVault(
    ids: readonly string[],
    before: string | null | undefined,
    sel: string | null,
    persistedIds?: readonly string[],
    onDropped?: (id: string) => void
  ): boolean {
    const saved = new Set(ids)
    this.savedIds.forEach((p) => {
      if (!saved.has(p)) {
        onDropped?.(p)
        if (this.hasTrackedProcess(p)) {
          this.removedIds.add(p)
        }
      }
    })
    this.savedIds = saved
    this.removedIds.forEach(
      (id) => (saved.has(id) || !this.hasTrackedProcess(id)) && this.removedIds.delete(id)
    )
    if (saved.size === 0 && sel === null && this.processes.size === 0) {
      this.driftingAccounts.clear()
      return false
    }
    if (before === undefined || before !== sel) {
      const gen = before === undefined ? 0 : ++this.driftGen
      const persisted = new Set(persistedIds ?? [])
      const all = [
        ...this.confirmedCounts.keys(),
        ...[...(persistedIds ?? []), ...this.pendingDriftedMap(sel).keys()].filter((id) =>
          saved.has(id)
        )
      ]
      this.driftingAccounts = new Map(
        all.filter((id) => this.isCandidate(id, sel)).map((id) => [id, gen])
      )
      return [...this.driftingAccounts.keys()].some((id) => saved.has(id) && !persisted.has(id))
    }
    this.driftingAccounts.forEach(
      (_, id) => !saved.has(id) && !this.hasTrackedProcess(id) && this.driftingAccounts.delete(id)
    )
    return false
  }
  noteRemoved(id: string): boolean {
    this.savedIds.delete(id)
    return this.hasTrackedProcess(id)
      ? (this.removedIds.add(id), false)
      : this.driftingAccounts.delete(id)
  }
  mayHaveDrifted = (id: string, sel: string | null | undefined): boolean =>
    this.isCandidate(id, sel) &&
    (this.driftingAccounts.has(id) || (this.unconfirmedCounts.get(id) ?? 0) > 0)
  driftingAccountIdsFor(
    cur: string | null | undefined,
    target: string | null,
    accounts: readonly { id: string }[]
  ): string[] {
    if (target === null) {
      return []
    }
    const list =
      cur === target
        ? [...this.driftingAccounts.keys()]
        : [...this.confirmedCounts.keys(), ...this.pendingDriftedMap(target).keys()]
    const saved = list.length ? new Set(accounts.map((a) => a.id)) : null
    return saved
      ? [...new Set(list.filter((id) => this.isCandidate(id, target) && saved.has(id)))]
      : []
  }
  noteObservedLogin(
    id: string | null,
    sel: string | null | undefined,
    at?: number | null
  ): boolean {
    let changed = false
    const cutoff = at === null ? null : (at ?? this.driftGen)
    if (cutoff !== null) {
      this.driftingAccounts.forEach((gen, k) => {
        if (k !== id && !this.hasTrackedProcess(k) && gen <= cutoff) {
          this.driftingAccounts.delete(k)
          changed = true
        }
      })
    }
    if (id !== null && id === sel) {
      const pending = [...this.pendingDriftedMap(sel)]
        .filter(([, g]) => cutoff === null || g > cutoff)
        .map(([k]) => k)
      for (const k of [...this.confirmedCounts.keys(), ...pending]) {
        if (this.isCandidate(k, sel) && !this.driftingAccounts.has(k)) {
          this.driftingAccounts.set(k, ++this.driftGen)
          changed = true
        }
      }
    }
    return changed
  }
  setProcess(
    proc: TrackedAgyProcess,
    key: string,
    sel: string | null | undefined,
    { tentative = false, markDrifting = true }: { tentative?: boolean; markDrifting?: boolean } = {}
  ): boolean {
    const prev = this.processes.get(proc)
    if (prev?.key === key && prev.tentative === tentative) {
      return false
    }
    if (prev) {
      this.adjust(prev.tentative, prev.key, -1)
    }
    this.processes.set(proc, { key, tentative })
    this.adjust(tentative, key, 1)
    if (tentative || !markDrifting || !this.isCandidate(key, sel)) {
      return false
    }
    const added = !this.driftingAccounts.has(key)
    this.driftingAccounts.set(key, ++this.driftGen)
    return added
  }
  deleteProcess(
    proc: TrackedAgyProcess,
    sel: string | null | undefined,
    { exited = true }: { exited?: boolean } = {}
  ): { previous: string | undefined; driftingAdded: boolean } {
    const entry = this.processes.get(proc)
    if (!entry) {
      return { previous: undefined, driftingAdded: false }
    }
    const { key, tentative } = entry
    this.processes.delete(proc)
    this.adjust(tentative, key, -1)
    if (!exited) {
      return { previous: key, driftingAdded: false }
    }
    const ps = this.pendingSwitch
    if (ps && this.isNamed(key) && (ps.target === null || key !== ps.target)) {
      ps.drifted.set(key, ++this.driftGen)
    }
    const existed = this.driftingAccounts.has(key)
    const add = !existed && tentative && this.isCandidate(key, sel)
    if (existed || add) {
      this.driftingAccounts.set(key, ++this.driftGen)
    }
    return { previous: key, driftingAdded: add }
  }
  releaseRemovedIfUnused = (key: string): boolean =>
    this.removedIds.has(key) && !this.hasTrackedProcess(key)
      ? (this.removedIds.delete(key), this.driftingAccounts.delete(key))
      : false
  private adjust(tentative: boolean, key: string, delta: 1 | -1): void {
    const counts = tentative ? this.unconfirmedCounts : this.confirmedCounts
    const next = (counts.get(key) ?? 0) + delta
    void (next > 0 ? counts.set(key, next) : counts.delete(key))
  }
  private pendingDriftedMap = (sel: string | null): ReadonlyMap<string, number> =>
    this.pendingSwitch && (this.pendingSwitch.target === null || this.pendingSwitch.target === sel)
      ? this.pendingSwitch.drifted
      : EMPTY_DRIFT
  private isNamed = (key: string): boolean => key !== NONE && key !== UNNAMED_LOGIN
  private isCandidate = (key: string, sel: string | null | undefined): boolean =>
    this.isNamed(key) && sel != null && key !== sel
}
