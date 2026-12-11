import { savedWorkspaceCatalog } from '../../persistence/profile-save-domains'
import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { PluginHostResult } from '../../../shared/plugins/workers/plugin-host-api'
import { visibleRepos } from '../../persistence/migrating-orcad-catalog/source/catalog/orcad-source-visibility'
import { projectPluginProjects } from '../workers/host-api/plugin-host-workspace-list'

type Project = PluginHostResult<'project.list'>['projects'][number]
type ProjectEvent = Extract<PluginEventName, `project.${string}`>
type Snapshot = Map<string, { project: Project; signature: string }>

const PROJECT_EVENTS: readonly ProjectEvent[] = [
  'project.added',
  'project.removed',
  'project.changed'
]

/** Unlike a display fallback, an unreadable migration view cannot establish a removal. */
export function readPluginProjectCatalog(
  store: Parameters<typeof visibleRepos>[0]
): PluginHostResult<'project.list'> {
  return projectPluginProjects({ repos: visibleRepos(store, undefined, true) })
}

/** Observe authoritative catalog writes, never host availability or a polling timer. */
export function watchPluginProjectCatalog(input: {
  read: () => PluginHostResult<'project.list'>
  events: {
    wantsEvent(event: PluginEventName): boolean
    emitEvent(event: PluginEventName, payload: unknown): void
  }
  onStateWritten: (listener: (domains: readonly string[] | undefined) => void) => () => void
  onListenersChanged: (listener: () => void) => () => void
}): () => void {
  let previous: Snapshot | null = null
  let disposed = false
  let draining = false
  const pending: { event: ProjectEvent; project: Project }[] = []
  const interested = () => PROJECT_EVENTS.some((event) => input.events.wantsEvent(event))
  const read = (): Snapshot | null => {
    try {
      const result = input.read()
      // An omitted row cannot prove a removal. Resume comparisons only on a complete catalog.
      if (result.truncated) {
        return null
      }
      const snapshot: Snapshot = new Map()
      for (const project of result.projects) {
        const key = JSON.stringify([project.hostId, project.id])
        if (snapshot.has(key)) {
          return null
        }
        snapshot.set(key, { project, signature: JSON.stringify(project) })
      }
      return snapshot
    } catch {
      return null
    }
  }
  const syncInterest = (): void => {
    if (disposed) {
      return
    }
    if (!interested()) {
      previous = null
      pending.length = 0
    } else if (previous === null) {
      previous = read()
    }
  }
  const drain = (): void => {
    if (draining) {
      return
    }
    draining = true
    try {
      while (!disposed && pending.length > 0) {
        const { event, project } = pending.shift()!
        if (input.events.wantsEvent(event)) {
          try {
            input.events.emitEvent(event, { project })
          } catch {
            // Event delivery must not interrupt the catalog mutation or its later events.
          }
        }
      }
    } finally {
      draining = false
    }
  }
  const changed = (domains: readonly string[] | undefined): void => {
    if (disposed || !savedWorkspaceCatalog(domains)) {
      return
    }
    if (!interested()) {
      syncInterest()
      return
    }
    const next = read()
    if (next === null) {
      return
    }
    const before = previous
    previous = next
    // Starting to listen establishes a baseline, not a replay of older additions.
    if (before === null) {
      return
    }
    for (const [key, row] of before) {
      if (!next.has(key)) {
        pending.push({ event: 'project.removed', project: row.project })
      }
    }
    for (const [key, row] of next) {
      const old = before.get(key)
      if (!old) {
        pending.push({ event: 'project.added', project: row.project })
      } else if (row.signature !== old.signature) {
        pending.push({ event: 'project.changed', project: row.project })
      }
    }
    drain()
  }
  const stopWrites = input.onStateWritten(changed)
  const stopListeners = input.onListenersChanged(syncInterest)
  syncInterest()
  return () => {
    disposed = true
    stopWrites()
    stopListeners()
    previous = null
    pending.length = 0
  }
}
