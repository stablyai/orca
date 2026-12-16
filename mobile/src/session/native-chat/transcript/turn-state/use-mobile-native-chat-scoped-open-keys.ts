// Open/closed disclosure keys for one chat: a chat switch starts empty, and the oldest key drops once
// too many are open.
import { useCallback, useState } from 'react'

const EMPTY_TURN_IDS: ReadonlySet<string> = new Set()
const MAX_EXPANDED_TURNS = 128

export function useMobileNativeChatScopedOpenKeys(
  scopeKey: string
): [ReadonlySet<string>, (key: string) => void] {
  const [state, setState] = useState<{ scopeKey: string; keys: ReadonlySet<string> }>(() => ({
    scopeKey,
    keys: new Set()
  }))
  const toggle = useCallback(
    (key: string) => {
      setState((current) => {
        const next = new Set(current.scopeKey === scopeKey ? current.keys : [])
        if (!next.delete(key)) {
          if (next.size >= MAX_EXPANDED_TURNS) {
            const oldest = next.values().next().value
            if (oldest) {
              next.delete(oldest)
            }
          }
          next.add(key)
        }
        return { scopeKey, keys: next }
      })
    },
    [scopeKey]
  )
  if (state.scopeKey !== scopeKey) {
    // Drop the old scope's keys now, not on the next toggle, so returning to it starts closed.
    setState({ scopeKey, keys: EMPTY_TURN_IDS })
  }
  return [state.scopeKey === scopeKey ? state.keys : EMPTY_TURN_IDS, toggle]
}
