import type { PanelMeta } from './contract'

const MAX_CONCURRENT_FETCHES = 2

export type ScheduledPanel = PanelMeta & { error?: string }
export type FetchHub = {
  root: string
  fetch: (name: string, options: { allowCost: boolean }) => Promise<void>
}
export type FetchStatus = { running: boolean; at?: number; error?: string }
type Job = FetchStatus & { startedAt?: number }

/** Runs `--fetch` behind the `--data` poll: by TTL, at most two at once, never awaited by it. */
export function createFetchScheduler({ now = Date.now }: { now?: () => number } = {}) {
  const jobs = new Map<string, Job>()
  let running = 0

  function job(root: string, name: string): Job {
    const id = JSON.stringify([root, name])
    const found = jobs.get(id) ?? { running: false }
    jobs.set(id, found)
    return found
  }

  function start(hub: FetchHub, name: string, allowCost: boolean): boolean {
    const state = job(hub.root, name)
    if (state.running || running >= MAX_CONCURRENT_FETCHES) {
      return false
    }
    running += 1
    state.running = true
    state.startedAt = now()
    void (async () => {
      try {
        await hub.fetch(name, { allowCost })
        delete state.error
        state.at = now()
      } catch (error) {
        state.error = error instanceof Error ? error.message : String(error)
      } finally {
        running -= 1
        state.running = false
      }
    })()
    return true
  }

  return {
    /** A panel with a cost is never due: only `request` may spend. */
    tick(hub: FetchHub, panels: ScheduledPanel[], selected: string): void {
      const due = panels.flatMap((panel) => {
        const seconds = panel.name === selected ? panel.refreshSeconds : panel.backgroundSeconds
        if (panel.cost || panel.error || seconds === undefined) {
          return []
        }
        const { startedAt = -Infinity } = job(hub.root, panel.name)
        return now() - startedAt >= seconds * 1000 ? [{ name: panel.name, startedAt }] : []
      })
      // The open panel first, then whoever waited longest, so none starves behind the cap.
      due.sort(
        (a, b) =>
          Number(b.name === selected) - Number(a.name === selected) ||
          (a.startedAt === b.startedAt ? 0 : a.startedAt < b.startedAt ? -1 : 1)
      )
      for (const { name } of due) {
        start(hub, name, false)
      }
    },
    /** A fetch the user asked for; false when it is already running or both slots are taken. */
    request: (hub: FetchHub, name: string): boolean => start(hub, name, true),
    status(root: string, name: string): FetchStatus {
      const { running: busy, at, error } = job(root, name)
      return { running: busy, ...(at === undefined ? {} : { at }), ...(error ? { error } : {}) }
    }
  }
}
