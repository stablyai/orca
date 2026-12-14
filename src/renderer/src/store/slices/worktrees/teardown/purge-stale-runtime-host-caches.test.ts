// Removing a paired machine drops what this window keyed by it, and by the WSL hosts it relayed:
// sender publications, browser profiles, catalog versions and authorities, and the empty row
// lists of repos that left with it. A repo another host still serves keeps its empty list.
import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { AgentSenderPublication } from '../../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { worktreeCatalogVersionKey } from '../listing/worktree-catalog-version-state'

const MACHINE = 'qa-win'
const OTHER = 'other-mac'
const MACHINE_HOST: ExecutionHostId = `runtime:${MACHINE}`
const RELAYED_HOST: ExecutionHostId = `runtime:${toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl-ubuntu'
})}`
const OTHER_HOST: ExecutionHostId = `runtime:${OTHER}`
const NOW = 1_700_000_000_000

const publication: AgentSenderPublication = {
  associations: [],
  principals: [],
  attachments: [],
  revision: { epoch: 'e1', revision: 1 }
}
const profiles = (id: string): BrowserSessionProfile[] => [
  { id, scope: 'default', partition: `persist:${id}`, label: id, source: null }
]

function repo(id: string, executionHostId: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#fff',
    worktreeBasePath: '/work',
    addedAt: NOW,
    executionHostId
  }
}

function worktree(id: string, repoId: string, hostId: ExecutionHostId): Worktree {
  return {
    id,
    repoId,
    path: `/work/${id}`,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: NOW,
    hostId
  }
}

function detected(id: string, repoId: string, hostId: ExecutionHostId): DetectedWorktree {
  return {
    ...worktree(id, repoId, hostId),
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

function removeMachine(seed: Parameters<typeof seedStore>[1]) {
  const store = createTestStore()
  seedStore(store, seed)
  store.getState().purgeStaleRuntimeHostState([MACHINE])
  return store.getState()
}

describe('removing a paired machine prunes its host-keyed caches', () => {
  it('drops its and its relayed WSL hosts’ sender publications, keeping other hosts’', () => {
    const state = removeMachine({
      agentSenderPublicationsByHost: {
        [MACHINE_HOST]: { '*': publication },
        [RELAYED_HOST]: { '*': publication },
        [OTHER_HOST]: { '*': publication },
        local: { '*': publication }
      }
    })
    expect(Object.keys(state.agentSenderPublicationsByHost).sort()).toEqual(['local', OTHER_HOST])
  })

  it('drops its and its relayed WSL hosts’ browser profile lists, keeping other hosts’', () => {
    const state = removeMachine({
      browserSessionProfilesByHostId: {
        [MACHINE_HOST]: profiles('machine'),
        [RELAYED_HOST]: profiles('relayed'),
        [OTHER_HOST]: profiles('other'),
        local: profiles('local')
      }
    })
    expect(Object.keys(state.browserSessionProfilesByHostId).sort()).toEqual(['local', OTHER_HOST])
  })

  it('drops its and its relayed WSL hosts’ catalog versions and authorities', () => {
    const version = { epoch: 'e1', sequence: 3 }
    const keys = [MACHINE_HOST, RELAYED_HOST, OTHER_HOST].map((host) =>
      worktreeCatalogVersionKey('repo-1', host)
    )
    const state = removeMachine({
      worktreeCatalogVersionByRepoHost: Object.fromEntries(keys.map((key) => [key, version])),
      worktreeCatalogAuthorityByRepoHost: Object.fromEntries(
        keys.map((key) => [key, { executionHostId: OTHER_HOST }])
      )
    })
    const kept = [worktreeCatalogVersionKey('repo-1', OTHER_HOST)]
    expect(Object.keys(state.worktreeCatalogVersionByRepoHost)).toEqual(kept)
    expect(Object.keys(state.worktreeCatalogAuthorityByRepoHost)).toEqual(kept)
  })
})

describe('removing a paired machine and the row lists of its repos', () => {
  it('drops the emptied row lists of a repo that left with it, relayed hosts’ included', () => {
    const state = removeMachine({
      repos: [repo('repo-gone', MACHINE_HOST), repo('repo-wsl', RELAYED_HOST)],
      worktreesByRepo: {
        'repo-gone': [worktree('repo-gone::/work/a', 'repo-gone', MACHINE_HOST)],
        'repo-wsl': [worktree('repo-wsl::/work/b', 'repo-wsl', RELAYED_HOST)]
      },
      detectedWorktreesByRepo: {
        'repo-gone': {
          repoId: 'repo-gone',
          worktrees: [detected('repo-gone::/work/a', 'repo-gone', MACHINE_HOST)],
          authoritative: true,
          source: 'git'
        }
      }
    })
    expect(state.repos).toEqual([])
    expect(state.worktreesByRepo).toEqual({})
    expect(state.detectedWorktreesByRepo).toEqual({})
  })

  it('keeps the empty row list of a repo another host still serves', () => {
    const state = removeMachine({
      repos: [repo('repo-shared', MACHINE_HOST), repo('repo-shared', OTHER_HOST)],
      worktreesByRepo: {
        'repo-shared': [worktree('repo-shared::/work/a', 'repo-shared', MACHINE_HOST)]
      }
    })
    expect(state.repos.map((entry) => entry.executionHostId)).toEqual([OTHER_HOST])
    expect(state.worktreesByRepo).toEqual({ 'repo-shared': [] })
  })
})
