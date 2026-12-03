import {
  MAIN_WINDOW_KEY,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { WorkspaceOwnerChange } from '../../../shared/window-ownership/window-owner-resolution'
import type { WindowOwnershipPorts } from './window-ownership-ports'

export function recordQuiescedChanges(
  quiescedBySource: Map<string, Set<WorkspaceIdentity>>,
  changes: readonly WorkspaceOwnerChange[],
  ports: WindowOwnershipPorts,
  skipWindows?: ReadonlySet<string>
): void {
  for (const change of changes) {
    if (change.toWindowKey !== MAIN_WINDOW_KEY && !ports.windows.isLive(change.toWindowKey)) {
      continue
    }
    if (skipWindows?.has(change.fromWindowKey) || !ports.windows.isLive(change.fromWindowKey)) {
      continue
    }
    let set = quiescedBySource.get(change.fromWindowKey)
    if (!set) {
      set = new Set()
      quiescedBySource.set(change.fromWindowKey, set)
    }
    set.add(change.workspace)
  }
}

export function mergeHeldInputMaps(
  target: Map<string, string>,
  incoming: ReadonlyMap<string, string>
): void {
  for (const [ptyId, text] of incoming) {
    if (text.length > 0) {
      target.set(ptyId, (target.get(ptyId) ?? '') + text)
    }
  }
}
