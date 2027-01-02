import { ClosedChoices, noClosedChoices } from './snooze/closed-choices'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { resolveWebSnoozes } from './snooze/web-snoozes'
import type { ActivityThreadSnapshot } from '../../activity/threads/activity-thread-projection'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { writerForProfile } from './thread-history-writer'
import type { SavedThread, SidebarThread } from './thread-record'

type History = {
  profile: string | null
  rows: Map<string, SavedThread>
  live?: Map<string, SavedThread>
  closedWakes?: ClosedChoices
}

export function useProfileHistory(
  active: readonly SidebarThread[],
  store: ActivityThreadSnapshot['storeData']
) {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const web = isWebClientLocation()
  const webHost = useAppStoreKeyWhen(
    web,
    'runtimeEnvironments',
    (hosts) => (hosts.length === 1 ? hosts[0] : null),
    null
  )
  // Browser clients share a default profile name. Keep their snoozes scoped to their pairing.
  const scope = !web
    ? profile
    : profile && webHost && JSON.stringify(['web-snoozes', profile, webHost.id, webHost.createdAt])
  const persistent = !!scope && typeof indexedDB !== 'undefined'
  const empty = useMemo<History>(() => ({ profile, rows: new Map() }), [profile])
  const [loaded, setLoaded] = useState<{
    scope: typeof scope
    writable: boolean
    history: History
  } | null>(null)
  const current = loaded?.scope === scope ? loaded : null
  const stored = current?.history ?? empty
  const { worktreesByRepo, detectedWorktreesByRepo, folderWorkspaces } = store
  const rows = useMemo(
    () =>
      web
        ? resolveWebSnoozes(
            stored.rows,
            active,
            worktreesByRepo,
            detectedWorktreesByRepo,
            folderWorkspaces
          )
        : stored.rows,
    [web, stored.rows, active, worktreesByRepo, detectedWorktreesByRepo, folderWorkspaces]
  )
  const history = rows === stored.rows ? stored : { ...stored, rows }
  // Resolve late workspace names immediately and keep them on the next write to this pairing.
  const setHistory = useCallback(
    (update: (previous: History) => History) => {
      setLoaded((latest) => {
        const same = latest?.scope === scope ? latest : null
        if (!same && persistent) {
          return latest
        }
        const prior = same?.history ?? empty
        const next = update(
          prior.rows === stored.rows && rows !== stored.rows ? { ...prior, rows } : prior
        )
        return next === prior ? latest : { scope, writable: same?.writable ?? false, history: next }
      })
    },
    [scope, persistent, empty, rows, stored.rows]
  )
  useEffect(() => {
    if (!persistent || !scope) {
      return
    }
    let disposed = false
    void writerForProfile(scope, web)
      .load()
      .then((rows) => {
        if (!disposed) {
          setLoaded({ scope, writable: true, history: { profile, rows } })
        }
      })
      .catch((error) => {
        console.warn('Could not load thread history', error)
        if (!disposed) {
          setLoaded({ scope, writable: false, history: empty })
        }
      })
    return () => {
      disposed = true
    }
  }, [profile, persistent, scope, web, empty])
  const ready = !persistent || !!current
  const writer = current?.writable && scope ? writerForProfile(scope, web) : null
  return { profile, persistent, history, setHistory, ready, writer }
}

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
  // The closed list leaves out an unused chat by its base row, so a choice for one must land there.
  if (visible && !changes.some((row) => previous.rows.get(row.key)?.unused)) {
    return applyWakes(previous, changes, visible)
  }
  const rows = combinedRows(previous)
  for (const row of changes) {
    rows.set(row.key, row)
  }
  return { profile, rows }
}
