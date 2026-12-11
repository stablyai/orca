import { shallow } from 'zustand/shallow'

type WorktreeRecordGeneration<TState, TValue> = {
  lastState: TState
  sourceA?: unknown
  sourceB?: unknown
  sources?: readonly unknown[]
  carried: ReadonlyMap<string, TValue> | null
  byWorktreeId: Map<string, TValue>
}

/** Why not `Object.keys`: a `Set`/`Map` value has none, so the default check
 *  would collapse every non-empty one onto the shared empty identity. */
function isEmptyValue<TValue extends object>(value: TValue): boolean {
  return value instanceof Set || value instanceof Map
    ? value.size === 0
    : Object.keys(value).length === 0
}

function sameSources(previous: readonly unknown[], next: readonly unknown[]): boolean {
  if (previous.length !== next.length) {
    return false
  }
  for (let index = 0; index < next.length; index += 1) {
    if (previous[index] !== next[index]) {
      return false
    }
  }
  return true
}

type WorktreeRecordSelectorOptions<TState, TValue extends object> = {
  build: (state: TState, worktreeId: string) => TValue
  empty: TValue
} & (
  | {
      readSourceA: (state: TState) => unknown
      readSourceB: (state: TState) => unknown
      readSources?: undefined
    }
  | {
      readSources: (state: TState) => readonly unknown[]
      readSourceA?: undefined
      readSourceB?: undefined
    }
)

/** Cache by source identity: Zustand runs each mounted selector on every write. Reuse equal records across generations so downstream memo gates hold. Returned records are shared; never mutate them. */
export function createWorktreeRecordSelector<TState, TValue extends object>(
  options: WorktreeRecordSelectorOptions<TState, TValue>
): (state: TState, worktreeId: string) => TValue {
  let generation: WorktreeRecordGeneration<TState, TValue> | null = null
  return (state, worktreeId) => {
    if (!generation || generation.lastState !== state) {
      if (options.readSourceA && options.readSourceB) {
        const sourceA = options.readSourceA(state)
        const sourceB = options.readSourceB(state)
        if (!generation || generation.sourceA !== sourceA || generation.sourceB !== sourceB) {
          generation = {
            lastState: state,
            sourceA,
            sourceB,
            carried: generation?.byWorktreeId ?? null,
            byWorktreeId: new Map()
          }
        } else {
          generation.lastState = state
        }
      } else {
        const sources = options.readSources!(state)
        if (!generation || !generation.sources || !sameSources(generation.sources, sources)) {
          generation = {
            lastState: state,
            sources,
            carried: generation?.byWorktreeId ?? null,
            byWorktreeId: new Map()
          }
        } else {
          generation.lastState = state
        }
      }
    }
    const cached = generation.byWorktreeId.get(worktreeId)
    if (cached !== undefined) {
      return cached
    }
    const built = options.build(state, worktreeId)
    const carried = generation.carried?.get(worktreeId)
    let value = built
    if (isEmptyValue(built)) {
      value = options.empty
    } else if (carried && shallow(carried, built)) {
      value = carried
    }
    generation.byWorktreeId.set(worktreeId, value)
    return value
  }
}
