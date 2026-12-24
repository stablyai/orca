import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { RuntimeWorkspaceCatalog } from '../../../runtime/workspaces/catalog/workspace-catalog'
import type { ResolvedWorktree } from '../../../runtime/workspaces/catalog/runtime-worktree-path-identity'
import { makeRepo } from '../../persistence-test-harness'
import { Store } from '../store'

export function pathStore(): Store {
  const store = new Store({ serializedState: '{}' })
  store.addRepo(makeRepo({ id: 'r', path: '/base' }))
  store.addRepo(makeRepo({ id: 'remote', path: '/base-remote', connectionId: 'server' }))
  return store
}

export function local(id: string) {
  return hostWorktreeTarget({ id, hostId: 'local' })
}

export function catalogIds(store: Store, target: string): string[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection only passes resolved rows through to the caller.
  const row = (id: string) => ({ id }) as ResolvedWorktree
  return RuntimeWorkspaceCatalog.prototype['listKnownResolvedWorktreesForExplicitTarget']
    .call({ store, buildResolvedWorktreeFromId: row }, target, row(target))
    .map((item) => item.id)
}
