// Removing a paired machine drops what this window keyed by it, and by the WSL hosts it relayed:
// sender publications, browser profiles, catalog versions and authorities, and the empty row
// lists of repos that left with it. A repo another host still serves keeps its empty list.
import { describe, expect, it } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree, Worktree } from '../../../../../../shared/worktree/types'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import type { AgentSenderPublication } from '../../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { worktreeCatalogVersionKey } from '../listing/worktree-catalog-version-state'
import { retiredRepoIdsOf } from './removed-runtime-host-caches'

const MACHINE = 'qa-win'
const OTHER = 'other-mac'
const MACHINE_HOST = toRuntimeExecutionHostId(MACHINE)
// The machine's own WSL host as the machine names it (`wsl:ubuntu`), so its relayed id carries an
// encoded colon: `relayed-wsl:qa-win:wsl%3Aubuntu`.
const RELAYED_ENV = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:ubuntu'
})
const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED_ENV)
// Sender publications are written under the unencoded `runtime:${environmentId}`.
const RELAYED_SENDER_KEY = `runtime:${RELAYED_ENV}`
const OTHER_HOST: ExecutionHostId = toRuntimeExecutionHostId(OTHER)
// Look-alikes that must survive: a prefix of the machine id, another host kind, and a WSL host
// relayed through a machine whose id merely starts with the removed one.
const PREFIX_HOST = toRuntimeExecutionHostId(`${MACHINE}0`)
const SSH_HOST: ExecutionHostId = `ssh:${MACHINE}`
const LOOKALIKE_RELAYED_ENV = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: `${MACHINE}0`,
  hostEnvironmentId: 'wsl:ubuntu'
})
const LOOKALIKE_RELAYED_HOST = toRuntimeExecutionHostId(LOOKALIKE_RELAYED_ENV)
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

// Removal callers pass the machine alone, or with the relayed hosts it retired (#68086).
const CALLERS = [{ removed: [MACHINE] }, { removed: [MACHINE, RELAYED_ENV] }]

function removeMachine(seed: Parameters<typeof seedStore>[1], removed: string[] = [MACHINE]) {
  const store = createTestStore()
  seedStore(store, seed)
  store.getState().purgeStaleRuntimeHostState(removed)
  return store.getState()
}

describe('removing a paired machine prunes its host-keyed caches', () => {
  it.each(CALLERS)(
    'drops its and its relayed WSL host’s sender publications ($removed)',
    ({ removed }) => {
      const state = removeMachine(
        {
          agentSenderPublicationsByHost: {
            [MACHINE_HOST]: { '*': publication },
            [RELAYED_SENDER_KEY]: { '*': publication },
            [RELAYED_HOST]: { '*': publication },
            [OTHER_HOST]: { '*': publication },
            [PREFIX_HOST]: { '*': publication },
            [SSH_HOST]: { '*': publication },
            [`runtime:${LOOKALIKE_RELAYED_ENV}`]: { '*': publication },
            local: { '*': publication }
          }
        },
        removed
      )
      expect(Object.keys(state.agentSenderPublicationsByHost).sort()).toEqual(
        ['local', OTHER_HOST, PREFIX_HOST, SSH_HOST, `runtime:${LOOKALIKE_RELAYED_ENV}`].sort()
      )
    }
  )

  it.each(CALLERS)(
    'drops its and its relayed WSL host’s browser profile lists ($removed)',
    ({ removed }) => {
      const state = removeMachine(
        {
          browserSessionProfilesByHostId: {
            [MACHINE_HOST]: profiles('machine'),
            [RELAYED_HOST]: profiles('relayed'),
            [OTHER_HOST]: profiles('other'),
            [PREFIX_HOST]: profiles('prefix'),
            [SSH_HOST]: profiles('ssh'),
            [LOOKALIKE_RELAYED_HOST]: profiles('lookalike'),
            local: profiles('local')
          }
        },
        removed
      )
      expect(Object.keys(state.browserSessionProfilesByHostId).sort()).toEqual(
        ['local', OTHER_HOST, PREFIX_HOST, SSH_HOST, LOOKALIKE_RELAYED_HOST].sort()
      )
    }
  )

  it.each(CALLERS)(
    'drops its and its relayed WSL host’s catalog versions and authorities ($removed)',
    ({ removed }) => {
      const version = { epoch: 'e1', sequence: 3 }
      const gone = [MACHINE_HOST, RELAYED_HOST].map((host) =>
        worktreeCatalogVersionKey('repo-1', host)
      )
      const kept = [
        worktreeCatalogVersionKey('repo-1', OTHER_HOST),
        worktreeCatalogVersionKey('repo-1', PREFIX_HOST),
        worktreeCatalogVersionKey('repo-1', SSH_HOST),
        worktreeCatalogVersionKey('repo-1', LOOKALIKE_RELAYED_HOST),
        // A repo whose id is the machine's id, on a host that stays.
        worktreeCatalogVersionKey(MACHINE, OTHER_HOST)
      ]
      const state = removeMachine(
        {
          worktreeCatalogVersionByRepoHost: Object.fromEntries(
            [...gone, ...kept].map((key) => [key, version])
          ),
          worktreeCatalogAuthorityByRepoHost: Object.fromEntries(
            [...gone, ...kept].map((key) => [key, { executionHostId: OTHER_HOST }])
          )
        },
        removed
      )
      expect(Object.keys(state.worktreeCatalogVersionByRepoHost).sort()).toEqual([...kept].sort())
      expect(Object.keys(state.worktreeCatalogAuthorityByRepoHost).sort()).toEqual([...kept].sort())
    }
  )

  it('replaces only the maps it prunes, and never edits the old ones in place', () => {
    const store = createTestStore()
    const senders = { [MACHINE_HOST]: { '*': publication }, [OTHER_HOST]: { '*': publication } }
    const versions = {
      [worktreeCatalogVersionKey('repo-1', OTHER_HOST)]: { epoch: 'e1', sequence: 1 }
    }
    seedStore(store, {
      agentSenderPublicationsByHost: senders,
      worktreeCatalogVersionByRepoHost: versions
    })
    store.getState().purgeStaleRuntimeHostState([MACHINE])
    const after = store.getState()
    expect(Object.keys(after.agentSenderPublicationsByHost)).toEqual([OTHER_HOST])
    // The old map still holds what it held; a map with nothing to drop is the same object.
    expect(Object.keys(senders)).toEqual([MACHINE_HOST, OTHER_HOST])
    expect(after.worktreeCatalogVersionByRepoHost).toBe(versions)
  })
})

describe('the repos a removal retires', () => {
  it('are only those still listed in repos, whatever else lost its owner', () => {
    expect([...retiredRepoIdsOf([{ id: 'listed' }], new Set(['listed', 'never-listed']))]).toEqual([
      'listed'
    ])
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
