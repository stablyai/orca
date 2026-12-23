import type { TaskSourceId } from '../../../../shared/work-items/task-providers'

let readyPluginTaskSources: readonly TaskSourceId[] | null = null

/** Records the enabled plugin task sources once the plugin catalog has loaded. */
export function setReadyPluginTaskSources(sources: readonly TaskSourceId[] | null): void {
  readyPluginTaskSources = sources
}

/** Returns enabled plugin task source IDs when catalog hydration is ready, or null before load. */
export function getReadyPluginTaskSources(): readonly TaskSourceId[] | null {
  return readyPluginTaskSources
}
