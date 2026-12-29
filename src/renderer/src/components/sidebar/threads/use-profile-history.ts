import { ClosedChoices, noClosedChoices } from './snooze/closed-choices'
import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import type { SavedThread } from './thread-record'

export function useProfileHistory() {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const persistent = !!profile && !isWebClientLocation() && typeof indexedDB !== 'undefined'
  const [history, setHistory] = useState<{
    profile: typeof profile
    rows: Map<string, SavedThread>
    live?: Map<string, SavedThread>
    closedWakes?: ClosedChoices
  }>(() => ({ profile, rows: new Map() }))
  const [loaded, setLoaded] = useState<{ profile: typeof profile; writable: boolean } | null>(null)

  const ready = !persistent || loaded?.profile === profile
  const writable = persistent && loaded?.profile === profile && loaded?.writable === true
  useEffect(() => {
    setLoaded(null)
    let disposed = false
    if (persistent) {
      void writerForProfile(profile)
        .load()
        .then((rows) => {
          if (disposed) {
            return
          }
          setHistory({ profile, rows })
          setLoaded({ profile, writable: true })
        })
        .catch((error) => {
          console.warn('Could not load thread history', error)
          if (!disposed) {
            setLoaded({ profile, writable: false })
          }
        })
    }
    return () => {
      disposed = true
    }
  }, [profile, persistent])
  const writer = writable && profile ? writerForProfile(profile) : null
  return { profile, persistent, history, setHistory, ready, writer }
}

type History = ReturnType<typeof useProfileHistory>['history']
export function combinedRows(history: History) {
  const rows = new Map(history.rows)
  history.closedWakes?.applyTo(rows)
  history.live?.forEach((row, key) => rows.set(key, row))
  return rows
}

// Keep timed changes off the history-wide migration and closed-thread paths.
function applyWakes(
  history: History,
  changes: SavedThread[],
  visible: ReadonlySet<string>
): History {
  let live = history.live
  const closed: SavedThread[] = []
  for (const row of changes) {
    if (visible.has(row.key) || live?.has(row.key)) {
      if (!live || live === history.live) {
        live = new Map(live)
      }
      live.set(row.key, row)
    } else {
      closed.push(row)
    }
  }
  const closedWakes = closed.length
    ? new ClosedChoices(history.closedWakes ?? noClosedChoices, closed)
    : history.closedWakes
  return { ...history, live, closedWakes }
}

export function updateChoices(
  previous: History,
  profile: History['profile'],
  changes: SavedThread[],
  visible?: ReadonlySet<string>
): History {
  if (!changes.length || previous.profile !== profile) {
    return previous
  }
  if (visible) {
    return applyWakes(previous, changes, visible)
  }
  const rows = combinedRows(previous)
  for (const row of changes) {
    rows.set(row.key, row)
  }
  return { profile, rows }
}
