import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { ResolvedWorktreeCatalog } from '../../../runtime/workspaces/catalog/resolved-worktree-catalog'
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
  return (
    ResolvedWorktreeCatalog.prototype.knownForTarget
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection reads only the store and the row builder.
      .call({ store, fromId: row } as unknown as ResolvedWorktreeCatalog, target, row(target))
      .map((item) => item.id)
  )
}
