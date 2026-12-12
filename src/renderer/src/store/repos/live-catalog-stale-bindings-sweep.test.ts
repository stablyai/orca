import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore } from '../testing/app-store-test-fixture'
import { dropReplacedDistroSessionBindings } from './live-catalog-stale-bindings'

const HOST = toRuntimeExecutionHostId('wsl:ubuntu')
const ENVIRONMENT = publicRuntimeEnvironment({
  id: 'wsl:ubuntu',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
})

function hostRepo(id: string): Repo {
  return {
    id,
    path: `/home/dev/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: HOST
  }
}

function moved(id: string): WslMovedProject {
  return {
    kind: 'repo',
    id,
    displayName: id,
    path: `\\\\wsl.localhost\\Ubuntu\\x\\${id}`,
    distro: 'Ubuntu'
  }
}

/** Counts reads of each repo's id, the cost the sweep pays per repo scan. */
function countedRepos(repos: Repo[]): { items: Repo[]; reads: () => number; reset: () => void } {
  let reads = 0
  for (const repo of repos) {
    const { id } = repo
    Object.defineProperty(repo, 'id', {
      enumerable: true,
      get: () => {
        reads++
        return id
      }
    })
  }
  return {
    items: repos,
    reads: () => reads,
    reset: () => {
      reads = 0
    }
  }
}

function bindings(count: number) {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`p${index}::/home/dev/p${index}`, HOST])
  )
}

describe('the replaced-distro sweep after a live project list', () => {
  // The common case: nothing was moved to this host, so its bindings are never walked.
  it('never walks the bindings when the move journal is empty', () => {
    let walks = 0
    const restored = new Proxy(bindings(300), {
      ownKeys(target) {
        walks++
        return Reflect.ownKeys(target)
      }
    })
    const store = createTestStore()
    store.setState({
      runtimeEnvironments: [ENVIRONMENT],
      wslMovedProjects: [],
      restoredRuntimeHostIdByWorkspaceSessionKey: restored
    })
    dropReplacedDistroSessionBindings(store.setState, store.getState, HOST, [hostRepo('other')])
    expect(walks).toBe(0)
  })

  it('reads the repo list a bounded number of times, not once per binding', () => {
    const repos = countedRepos(Array.from({ length: 200 }, (_, index) => hostRepo(`r${index}`)))
    const store = createTestStore()
    store.setState({
      runtimeEnvironments: [ENVIRONMENT],
      wslMovedProjects: Array.from({ length: 300 }, (_, index) => moved(`p${index}`)),
      repos: repos.items,
      restoredRuntimeHostIdByWorkspaceSessionKey: bindings(300)
    })
    repos.reset()
    dropReplacedDistroSessionBindings(store.setState, store.getState, HOST, [hostRepo('other')])
    // 300 × 200 = 60k reads when each binding scans the list; a lookup built once stays linear.
    expect(repos.reads()).toBeLessThan(10 * 200)
    expect(store.getState().restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({})
  })
})
