import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  savedWorkspaceCatalog,
  WORKTREE_METADATA_DOMAINS
} from '../../../persistence/profile-save-domains'

const LISTED_METADATA: ReadonlySet<string> = new Set(WORKTREE_METADATA_DOMAINS)
type WorkspaceLayoutSettings = Pick<
  ReturnType<RuntimeStore['getSettings']>,
  'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'
>
const counters = new WeakMap<RuntimeStore, WorkspaceLayoutSettings & { value: number }>()

/**
 * Tracks catalog writes and the workspace layout inputs to the fingerprint. Null when the store
 * can't report its writes.
 */
export function listedCatalogRevision(store: RuntimeStore): number | null {
  if (typeof store.onStateWritten !== 'function') {
    return null
  }
  const { workspaceDir, nestWorkspaces, workspaceDirHistory } = store.getSettings()
  const known = counters.get(store)
  if (known) {
    // Compare live settings so a rolled-back layout change also invalidates the cached proof.
    if (
      known.workspaceDir !== workspaceDir ||
      known.nestWorkspaces !== nestWorkspaces ||
      known.workspaceDirHistory !== workspaceDirHistory
    ) {
      known.workspaceDir = workspaceDir
      known.nestWorkspaces = nestWorkspaces
      known.workspaceDirHistory = workspaceDirHistory
      known.value++
    }
    return known.value
  }
  const counter = { value: 0, workspaceDir, nestWorkspaces, workspaceDirHistory }
  store.onStateWritten((domains) => {
    if (savedWorkspaceCatalog(domains) || domains?.some((domain) => LISTED_METADATA.has(domain))) {
      counter.value++
    }
  })
  counters.set(store, counter)
  return counter.value
}
