// @vitest-environment happy-dom
import type React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Command, CommandList } from '@/components/ui/command'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getRepoHostIdentity } from '../../../../../shared/repository/repo-host-identity'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SshConnectionStatus } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { WorktreeJumpPaletteWorktreeRow } from './worktree-jump-palette-worktree-row'
import type { WorktreePaletteItem } from '../worktree-jump-palette-model'
import { makeRepo, makeWorktree } from '../worktree-jump-palette-test-fixtures'

type RowController = React.ComponentProps<typeof WorktreeJumpPaletteWorktreeRow>['controller']

const initialState = useAppStore.getState()
const baseRepo = makeRepo()
const worktreeId = `${baseRepo.id}::/tmp/ws-1`
const directRepo: Repo = { ...baseRepo, connectionId: 'direct', executionHostId: 'ssh:direct' }
const pairedRepo: Repo = { ...baseRepo, connectionId: 'target', executionHostId: 'runtime:paired' }
const directWorktree = makeWorktree(worktreeId, 'Direct copy', { hostId: 'ssh:direct' })
const pairedWorktree = makeWorktree(worktreeId, 'Paired copy', {
  hostId: 'ssh:target',
  runtimeOwnerEnvironmentId: 'paired'
})

beforeEach(() => {
  useAppStore.setState({
    repos: [directRepo, pairedRepo],
    worktreesByRepo: { [baseRepo.id]: [directWorktree, pairedWorktree] },
    runtimeStatusByEnvironmentId: new Map([
      ['paired', { checkedAt: 1, status: createCompatibleRuntimeStatusResponse().result }]
    ])
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

function sshState(targetId: string, status: SshConnectionStatus) {
  return { targetId, status, error: null, reconnectAttempt: 0 }
}

function pairedSshState(status: SshConnectionStatus | null): AppState['sshStateByEnvironment'] {
  return new Map([
    [
      'paired',
      {
        connectionStates: new Map(status ? [['target', sshState('target', status)]] : []),
        targetLabels: new Map(),
        targetGenerations: new Map(),
        removedTargetLabels: new Map(),
        targetsHydrated: true
      }
    ]
  ])
}

const controller: RowController = {
  repoMap: new Map([[baseRepo.id, directRepo]]),
  repoByHostIdentity: new Map(
    [directRepo, pairedRepo].map((repo) => [getRepoHostIdentity(repo), repo])
  ),
  activeWorktreeId: null,
  activeWorkspaceExecutionHostId: null,
  hostOptions: [],
  hostFilterActive: false,
  hasQuery: false,
  lastVisitedAtByWorktreeId: {},
  paletteNowMs: 0,
  handleSelectItem: () => {},
  filterHiddenIdentities: new Set()
}

function readSshBadge(worktree: Worktree): string | null {
  const entry: WorktreePaletteItem = {
    id: worktree.id,
    type: 'worktree',
    worktree,
    match: {
      worktreeId: worktree.id,
      matchedFields: [],
      displayNameRanges: [],
      branchRanges: [],
      repoRanges: [],
      hostRanges: [],
      supportingText: null,
      qualityClass: null,
      rank: null,
      lastActiveAt: null,
      activity: { ageBucket: null, timestamp: 0 }
    }
  }
  const { container } = render(
    <Command>
      <CommandList>
        <WorktreeJumpPaletteWorktreeRow entry={entry} renderKey="row" controller={controller} />
      </CommandList>
    </Command>
  )
  return (
    container
      .querySelector('[aria-label="SSH remote"], [aria-label="SSH disconnected"]')
      ?.getAttribute('aria-label') ?? null
  )
}

it.each([
  ['connected', 'disconnected', 'SSH remote', 'SSH disconnected'],
  ['disconnected', 'connected', 'SSH disconnected', 'SSH remote']
] as const)(
  'reads each same-id twin copy from its own host (direct %s, paired %s)',
  (directStatus, pairedStatus, directBadge, pairedBadge) => {
    useAppStore.setState({
      sshConnectionStates: new Map([['direct', sshState('direct', directStatus)]]),
      sshStateByEnvironment: pairedSshState(pairedStatus)
    })
    expect([readSshBadge(directWorktree), readSshBadge(pairedWorktree)]).toEqual([
      directBadge,
      pairedBadge
    ])
  }
)

it('does not read a paired copy as disconnected before its server publishes the target', () => {
  useAppStore.setState({
    sshConnectionStates: new Map(),
    sshStateByEnvironment: pairedSshState(null)
  })
  expect(readSshBadge(pairedWorktree)).toBe('SSH remote')
})
