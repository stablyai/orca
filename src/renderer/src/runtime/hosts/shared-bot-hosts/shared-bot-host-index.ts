import type { SharedBotHostView } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { setProjectsHiddenHosts } from '../../../../../shared/project/catalog/hidden-projects'

type SharedBotHostIndex = {
  views: readonly SharedBotHostView[]
  byEnvironment: ReadonlyMap<string, SharedBotHostView>
}

export function indexSharedBotHosts(views: readonly SharedBotHostView[]): SharedBotHostIndex {
  const byEnvironment = new Map<string, SharedBotHostView>()
  for (const view of views) {
    if (!byEnvironment.has(view.environmentId)) {
      byEnvironment.set(view.environmentId, view)
    }
  }
  return { views, byEnvironment }
}

export function applySharedHostMembership(
  before: SharedBotHostIndex,
  after: SharedBotHostIndex,
  hostsChanged: (endedEnvironmentIds: readonly string[]) => void
): void {
  const ended = [...before.byEnvironment.keys()].filter((id) => !after.byEnvironment.has(id))
  if (ended.length === 0 && before.byEnvironment.size === after.byEnvironment.size) {
    return
  }
  setProjectsHiddenHosts(new Set([...after.byEnvironment.keys()].map(toRuntimeExecutionHostId)))
  hostsChanged(ended)
}

export function withSharedBotSidebarOrder(
  index: SharedBotHostIndex,
  environmentId: string,
  sidebarOrder: number | undefined
): SharedBotHostIndex {
  let changed = false
  const next = index.views.map((view) => {
    if (view.environmentId !== environmentId || view.sidebarOrder === sidebarOrder) {
      return view
    }
    changed = true
    return { ...view, sidebarOrder }
  })
  return changed ? indexSharedBotHosts(next) : index
}
