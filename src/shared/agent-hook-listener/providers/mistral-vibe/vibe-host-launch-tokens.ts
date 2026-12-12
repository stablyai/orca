import type { HookListenerState } from '../../listener-state'

const MAX_PANES = 1024
// Host spawn evidence, not hook state: it outlives process and status cache clears.
const tokensByState = new WeakMap<HookListenerState, Map<string, string>>()

function tokens(state: HookListenerState): Map<string, string> {
  let map = tokensByState.get(state)
  if (!map) {
    map = new Map()
    tokensByState.set(state, map)
  }
  return map
}

/** The launch token the host last spawned this pane with; a pane without one is cleared. */
export function recordVibeHostLaunchToken(
  state: HookListenerState,
  paneKey: string,
  launchToken: string | undefined
): void {
  const map = tokens(state)
  map.delete(paneKey)
  if (!launchToken?.trim()) {
    return
  }
  map.set(paneKey, launchToken.trim())
  if (map.size > MAX_PANES) {
    map.delete(map.keys().next().value!)
  }
}

export function readVibeHostLaunchToken(
  state: HookListenerState,
  paneKey: string
): string | undefined {
  return tokensByState.get(state)?.get(paneKey)
}

export function moveVibeHostLaunchToken(
  state: HookListenerState,
  fromPaneKey: string,
  toPaneKey: string
): void {
  const map = tokensByState.get(state)
  const token = map?.get(fromPaneKey)
  if (map && token !== undefined) {
    map.delete(fromPaneKey)
    map.set(toPaneKey, token)
  }
}
