// Sends a window's desktop overlay patches to main one at a time and keeps any main did not take,
// merged with later ones, until a retry lands. Callers that must know the overlay holds this
// window's state (a window handing its workspaces over) wait on `settled`.

import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'

type Patch = PureClientDesktopOverlayPatch
type SavePatch = (
  environmentId: string,
  patch: Patch
) => Promise<boolean | void> | boolean | void | undefined

const FIRST_RETRY_MS = 1_000
const LAST_RETRY_MS = 30_000

function mergeKeyed<V>(
  olderSet: Readonly<Record<string, V>> | undefined,
  olderRemove: readonly string[] | undefined,
  newerSet: Readonly<Record<string, V>> | undefined,
  newerRemove: readonly string[] | undefined
): { set?: Record<string, V>; remove?: string[] } {
  const set: Record<string, V> = { ...olderSet }
  const remove = new Set(olderRemove)
  for (const key of newerRemove ?? []) {
    delete set[key]
    remove.add(key)
  }
  for (const [key, value] of Object.entries(newerSet ?? {})) {
    remove.delete(key)
    set[key] = value
  }
  return {
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(remove.size > 0 ? { remove: [...remove] } : {})
  }
}

/** One patch with the effect of applying `older`, then `newer`. */
export function mergeOverlayPatches(older: Patch | null, newer: Patch | null): Patch | null {
  if (!older || !newer) {
    return older ?? newer
  }
  const pages = mergeKeyed(
    older.browserPagesSet,
    older.browserPagesRemove,
    newer.browserPagesSet,
    newer.browserPagesRemove
  )
  const meta = mergeKeyed(
    older.browserTabMetaSet,
    older.browserTabMetaRemove,
    newer.browserTabMetaSet,
    newer.browserTabMetaRemove
  )
  const drafts = mergeKeyed(
    older.draftsSet,
    older.draftsRemove,
    newer.draftsSet,
    newer.draftsRemove
  )
  // A page set's stand-ins go with the set that named them.
  const keepSaved: Record<string, readonly string[]> = {}
  for (const wsId of Object.keys(pages.set ?? {})) {
    const ids =
      newer.browserPagesSet?.[wsId] !== undefined
        ? newer.browserPagesKeepSaved?.[wsId]
        : older.browserPagesKeepSaved?.[wsId]
    if (ids) {
      keepSaved[wsId] = ids
    }
  }
  return {
    ...(pages.set ? { browserPagesSet: pages.set } : {}),
    ...(pages.remove ? { browserPagesRemove: pages.remove } : {}),
    ...(Object.keys(keepSaved).length > 0 ? { browserPagesKeepSaved: keepSaved } : {}),
    ...(meta.set ? { browserTabMetaSet: meta.set } : {}),
    ...(meta.remove ? { browserTabMetaRemove: meta.remove } : {}),
    ...(drafts.set ? { draftsSet: drafts.set } : {}),
    ...(drafts.remove ? { draftsRemove: drafts.remove } : {})
  }
}

export function createOverlayPatchSender(environmentId: string, save: SavePatch) {
  let queued: Patch | null = null
  let inFlight: Promise<void> | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retryMs = FIRST_RETRY_MS
  // Off after `stopRetrying` until the window sends or settles again.
  let retrying = true

  const clearRetry = (): void => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }
  const pump = (): void => {
    if (inFlight || !queued) {
      return
    }
    const sending = queued
    queued = null
    // Called now, not on a later tick, so patches reach main in the order this window made them.
    let reply: ReturnType<SavePatch>
    try {
      reply = save(environmentId, sending)
    } catch {
      reply = false
    }
    inFlight = Promise.resolve(reply)
      .then(
        (taken) => taken !== false,
        () => false
      )
      .then((taken) => {
        inFlight = null
        if (taken) {
          retryMs = FIRST_RETRY_MS
          pump()
          return
        }
        // Main did not take it: keep it under anything newer, and try again later.
        queued = mergeOverlayPatches(sending, queued)
        if (retrying && retryTimer === null) {
          retryTimer = setTimeout(() => {
            retryTimer = null
            pump()
          }, retryMs)
          retryMs = Math.min(retryMs * 2, LAST_RETRY_MS)
        }
      })
  }

  return {
    send: (patch: Patch): void => {
      retrying = true
      queued = mergeOverlayPatches(queued, patch)
      pump()
    },
    /**
     * Sends whatever waits now, even while an earlier save is still out: the window is closing, so
     * nothing later would send it. Main takes a window's saves in the order it sent them.
     */
    sendWaitingNow: (): void => {
      if (!queued) {
        return
      }
      const sending = queued
      queued = null
      try {
        void Promise.resolve(save(environmentId, sending)).catch(() => {})
      } catch {
        // The window is closing; there is no later save to keep this for.
      }
    },
    /** Tries anything waiting now; true once main took every patch sent so far. */
    settled: async (): Promise<boolean> => {
      retrying = true
      clearRetry()
      pump()
      while (inFlight) {
        await inFlight
      }
      return queued === null
    },
    /** Stops retrying, also for a save still out; anything kept goes with the next `send` or `settled`. */
    stopRetrying: (): void => {
      retrying = false
      clearRetry()
    }
  }
}
