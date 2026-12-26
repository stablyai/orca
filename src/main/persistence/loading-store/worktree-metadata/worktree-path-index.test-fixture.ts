import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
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
