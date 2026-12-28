import type { AgentPaneThread } from './activity-thread-types'

type Threads = AgentPaneThread[]
type PaneIndex = Pick<ReadonlyMap<string, { thread: AgentPaneThread; order: number }>, 'get'>
type Changes = { previous: WeakRef<Threads>; replacements: Threads; index: PaneIndex }
const watched = new WeakSet<Threads>()
const changes = new WeakMap<Threads, Changes>()
const sources = new WeakMap<Threads, Threads>()

export function watchThreadReplacements(rows: Threads) {
  watched.add(sources.get(rows) ?? rows)
}

export function threadReplacements(previous: Threads, rows: Threads) {
  const delta = changes.get(rows)
  return delta?.previous.deref() === previous ? delta : undefined
}

// Only the inbox concatenates overflow. Its tail may change independently of the listed panes.
export function linkInboxRows(rows: Threads, base: Threads, previous?: Threads) {
  sources.set(rows, base)
  const delta = changes.get(base)
  if (
    previous &&
    delta &&
    sources.has(previous) &&
    delta.previous.deref() === sources.get(previous)
  ) {
    changes.set(rows, { ...delta, previous: new WeakRef(previous) })
  }
}

export function tracksReplacements(rows: Threads) {
  return watched.has(rows)
}

export function publishReplacements(
  previous: Threads,
  rows: Threads,
  replacements: Threads,
  index: PaneIndex
) {
  changes.set(rows, { previous: new WeakRef(previous), replacements, index })
}
