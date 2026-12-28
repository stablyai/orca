import { realpath } from 'node:fs/promises'
import {
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  isRepoOnCatalogHost,
  parseRoutableExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { Repo } from '../../shared/repository/repo-types'
import type { Store } from '../persistence/loading-store/store'
import { detectIndexedRepoIcon } from '../repository-icons/repo-icon-index'
import { readProjectIdentity } from '../runtime/repositories/removed-project-ledger'

type Catalog = Pick<Store, 'getRepos' | 'updateRepo'>
type Target = {
  id: string
  host: string
  path: string
  root: string
  identity: Promise<string | null>
}

export class NestedRepoIconRepairs {
  private readonly targets: Target[] = []

  constructor(private readonly owner: 'desktop' | 'runtime') {}

  private eligible(repo: Repo): boolean {
    // Paired runtimes stamp their own native rows with the client address.
    const local =
      isRepoOnCatalogHost(repo) ||
      (this.owner === 'runtime' &&
        parseRoutableExecutionHostId(getRepoExecutionHostId(repo))?.kind === 'runtime' &&
        !getRepoRoutingConnectionId(repo))
    // A user-cleared icon is null.
    return local && repo.kind !== 'folder' && repo.repoIcon === undefined
  }

  consider(repo: Repo, root: string | null): void {
    if (root && this.eligible(repo)) {
      this.targets.push({
        id: repo.id,
        host: getRepoExecutionHostId(repo),
        path: repo.path,
        root,
        identity: readProjectIdentity({ path: root, kind: 'git' })
      })
    }
  }

  // Keep optional enrichment outside group moves, acceptance and rollback.
  start(store: Catalog, notify: () => void): void {
    if (this.targets.length) {
      void this.apply(store, notify).catch((error) =>
        console.warn('[project-groups] Icon refresh failed', error)
      )
    }
  }

  private async apply(store: Catalog, notify: () => void): Promise<void> {
    let changed = false
    for (const { id, host, path, root, identity } of this.targets) {
      try {
        // Normalized catalog keys can match different folders on case-sensitive volumes.
        const checkout = await identity
        if (!checkout || (await realpath(path)) !== root) {
          continue
        }
        const icon = await detectIndexedRepoIcon(root)
        if (
          !icon ||
          (await realpath(path)) !== root ||
          (await readProjectIdentity({ path: root, kind: 'git' })) !== checkout
        ) {
          continue
        }
        const current = store
          .getRepos()
          .find((repo) => repo.id === id && getRepoExecutionHostId(repo) === host)
        if (current?.path === path && this.eligible(current)) {
          store.updateRepo(current, { repoIcon: icon })
          changed = true
        }
      } catch {
        // The project can disappear during discovery. A later explicit import may try again.
      }
    }
    if (changed) {
      notify()
    }
  }
}
