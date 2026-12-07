const NO_REPOSITORY_RECHECK_MS = 10 * 60_000
const MAX_NO_REPOSITORY_WORKSPACES = 128
// Each spelling adds one `AND NOT (...)` term to the drain query; 128 * 4 stays well under SQLite's expression depth of 1000.
const MAX_SPELLINGS_PER_WORKSPACE = 4

// One workspace key can be stored under several cwd spellings (`/ws` and `/ws/`); the drain must exclude them all.
type NoRepositoryWorkspace = { cwds: Set<string>; wslDistro: string | null; until: number }

/** Bounded, expiring set of workspaces known to have no Git repository, so cleanup skips Git, logs and rewrites there. */
export class NoRepositoryWorkspaceCache {
  private readonly entries = new Map<string, NoRepositoryWorkspace>()

  constructor(private readonly now: () => number) {}

  /** Every stored cwd spelling of a live entry, for the drain query to exclude. */
  exclusions(): { cwd: string; wslDistro: string | null }[] {
    const now = this.now()
    const workspaces: { cwd: string; wslDistro: string | null }[] = []
    for (const [key, entry] of this.entries) {
      if (now >= entry.until) {
        this.entries.delete(key)
        continue
      }
      for (const cwd of entry.cwds) {
        workspaces.push({ cwd, wslDistro: entry.wslDistro })
      }
    }
    return workspaces
  }

  /**
   * True when `key` is a live entry and every `cwd` is (now) one of its excluded spellings. False when a spelling
   * doesn't fit, so the caller re-probes and requeues those rows instead of letting them hold the drain window.
   */
  matches(key: string, cwds: readonly string[]): boolean {
    const entry = this.entries.get(key)
    if (!entry || entry.until <= this.now()) {
      return false
    }
    for (const cwd of cwds) {
      if (!entry.cwds.has(cwd) && entry.cwds.size >= MAX_SPELLINGS_PER_WORKSPACE) {
        return false
      }
      entry.cwds.add(cwd)
    }
    return true
  }

  note(key: string, wslDistro: string | null, cwds: readonly string[]): void {
    const previous = this.entries.get(key)
    this.entries.delete(key)
    if (this.entries.size >= MAX_NO_REPOSITORY_WORKSPACES) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) {
        this.entries.delete(oldest)
      }
    }
    this.entries.set(key, {
      cwds: new Set(
        [...new Set([...(previous?.cwds ?? []), ...cwds])].slice(0, MAX_SPELLINGS_PER_WORKSPACE)
      ),
      wslDistro,
      until: this.now() + NO_REPOSITORY_RECHECK_MS
    })
  }
}
