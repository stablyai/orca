import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { resolveKeyedFolderWorkspaceSelection } from './workspace-selector-candidates'

/** The folder workspace a selector names, with the catalog rows it was read from. */
export function managedFolderWorkspace(
  store: RuntimeStore,
  selector: string,
  requiredHostId?: ExecutionHostId
) {
  const projectGroups = store.getProjectGroups()
  const repos = store.getRepos()
  const selected = resolveKeyedFolderWorkspaceSelection(
    { folderWorkspaces: store.getFolderWorkspaces?.() ?? [], projectGroups, repos },
    selector,
    requiredHostId
  )
  return selected ? { ...selected, catalog: { projectGroups, repos } } : null
}
