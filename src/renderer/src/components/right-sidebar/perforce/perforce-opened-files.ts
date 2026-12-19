import { useEffect, useSyncExternalStore } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import {
  perforceWorkspaceKey,
  runPerforceOperation,
  type PerforceWorkspaceTarget
} from '../../../runtime/runtime-perforce-client'

const EMPTY: ReadonlySet<string> = new Set()

const openedByKey = new Map<string, ReadonlySet<string>>()
const listeners = new Set<() => void>()
const pollers = new Map<string, { subscribers: number; stop: () => void }>()
const readsStarted = new Map<string, number>()
const readPublished = new Map<string, number>()

/** A ticket for a status read about to start; pass it to `publishPerforceOpenedFiles`. */
export function beginPerforceOpenedRead(target: PerforceWorkspaceTarget): number {
  const key = perforceWorkspaceKey(target)
  const ticket = (readsStarted.get(key) ?? 0) + 1
  readsStarted.set(key, ticket)
  return ticket
}

/**
 * Records which workspace-relative paths are opened for edit; unchanged sets keep their identity.
 * Why the ticket: the panel and the editor tabs both read status, and a read that started earlier
 * (before a revert, say) must not overwrite one that started later.
 */
export function publishPerforceOpenedFiles(
  target: PerforceWorkspaceTarget,
  entries: readonly { path: string; group: string }[],
  ticket: number
): void {
  const key = perforceWorkspaceKey(target)
  if (ticket < (readPublished.get(key) ?? 0)) {
    return
  }
  readPublished.set(key, ticket)
  const next = new Set(entries.filter((e) => e.group === 'opened').map((e) => e.path))
  const previous = openedByKey.get(key)
  if (previous && previous.size === next.size && [...next].every((p) => previous.has(p))) {
    return
  }
  openedByKey.set(key, next)
  listeners.forEach((listener) => listener())
}

async function readOpenedFiles(target: PerforceWorkspaceTarget): Promise<void> {
  try {
    const ticket = beginPerforceOpenedRead(target)
    const status = await runPerforceOperation(target, 'status', {})
    publishPerforceOpenedFiles(target, status.entries, ticket)
  } catch {
    // Keep the last known state; the panel surfaces status errors.
  }
}

const refreshes = new Map<string, { done: Promise<void>; again: boolean }>()

/**
 * Every editor tab of a workspace asks after mounting and saving, and each status runs a full
 * workspace scan; so one runs at a time per workspace, and anything asked meanwhile reruns it once.
 */
export function refreshPerforceOpenedFiles(target: PerforceWorkspaceTarget): Promise<void> {
  const key = perforceWorkspaceKey(target)
  const running = refreshes.get(key)
  if (running) {
    running.again = true
    return running.done
  }
  const refresh = { done: Promise.resolve(), again: false }
  refresh.done = (async () => {
    try {
      do {
        refresh.again = false
        await readOpenedFiles(target)
      } while (refresh.again)
    } finally {
      refreshes.delete(key)
    }
  })()
  refreshes.set(key, refresh)
  return refresh.done
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** True when the file is opened for edit; polls status while any tab is watching the workspace. */
export function usePerforceOpenedForEdit(
  target: PerforceWorkspaceTarget | null,
  relativePath: string,
  enabled: boolean,
  isDirty: boolean,
  refreshIntervalSeconds: number
): boolean {
  const key = target ? perforceWorkspaceKey(target) : ''
  const opened = useSyncExternalStore(subscribe, () => openedByKey.get(key) ?? EMPTY)

  useEffect(() => {
    if (!enabled || !target) {
      return
    }
    let poller = pollers.get(key)
    if (!poller) {
      const refresh = (): void => void refreshPerforceOpenedFiles(target)
      let stop = (): void => undefined
      if (refreshIntervalSeconds > 0) {
        // Why: a hidden window has no tab to mark; the poll resumes, with a refresh, when it shows.
        stop = installWindowVisibilityInterval({
          run: refresh,
          intervalMs: refreshIntervalSeconds * 1000
        })
      } else {
        refresh()
      }
      poller = { subscribers: 0, stop }
      pollers.set(key, poller)
    }
    poller.subscribers += 1
    return () => {
      poller.subscribers -= 1
      if (poller.subscribers === 0) {
        poller.stop()
        pollers.delete(key)
      }
    }
  }, [enabled, target, key, refreshIntervalSeconds])

  // Why: a save may have opened the file for edit; pick that up without waiting for the next poll.
  useEffect(() => {
    if (enabled && target && !isDirty) {
      void refreshPerforceOpenedFiles(target)
    }
  }, [enabled, target, isDirty])

  return enabled && opened.has(relativePath)
}
