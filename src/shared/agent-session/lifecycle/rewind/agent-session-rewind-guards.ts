import type * as React from 'react'

/** Where a rewind's in-flight guards live; `scope` names the chat they belong to. */
export type AgentSessionRewindGuards = {
  useGuardRef: <T>(name: string, initial: T, scope: string) => { current: T }
  useGuardState: <T>(
    name: string,
    initial: T,
    scope: string
  ) => [T, (action: React.SetStateAction<T>) => void]
}

function isUpdater<T>(action: React.SetStateAction<T>): action is (previous: T) => T {
  return typeof action === 'function'
}

/** One chat's cell; back at `initial`, the entry is deleted, so settled chats keep nothing. */
function cellRef<T>(cells: Map<string, T>, scope: string, initial: T): { current: T } {
  return {
    get current(): T {
      return cells.get(scope) ?? initial
    },
    set current(value: T) {
      if (value === initial) {
        cells.delete(scope)
      } else {
        cells.set(scope, value)
      }
    }
  }
}

function withCell<T>(
  cells: ReadonlyMap<string, T>,
  scope: string,
  initial: T,
  action: React.SetStateAction<T>
): ReadonlyMap<string, T> {
  const value = cells.get(scope) ?? initial
  const next = isUpdater(action) ? action(value) : action
  if (next === value) {
    return cells
  }
  const out = new Map(cells)
  cellRef(out, scope, initial).current = next
  return out
}

/** Guards for a view that moves between chats: one cell per chat, so one chat's rewind never holds another. */
export function perChatAgentSessionRewindGuards({
  useCallback,
  useMemo,
  useState
}: Pick<typeof React, 'useCallback' | 'useMemo' | 'useState'>): AgentSessionRewindGuards {
  return {
    useGuardRef: <T>(_name: string, initial: T, scope: string) => {
      const [cells] = useState(() => new Map<string, T>())
      return useMemo(() => cellRef(cells, scope, initial), [cells, scope, initial])
    },
    useGuardState: <T>(_name: string, initial: T, scope: string) => {
      const [cells, setCells] = useState<ReadonlyMap<string, T>>(() => new Map())
      const set = useCallback(
        (action: React.SetStateAction<T>) =>
          setCells((current) => withCell(current, scope, initial, action)),
        [scope, initial]
      )
      return [cells.get(scope) ?? initial, set]
    }
  }
}
