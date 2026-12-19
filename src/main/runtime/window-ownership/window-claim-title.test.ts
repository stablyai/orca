import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { WindowClaim } from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import { describeWindowClaimTitle } from './window-claim-title'

const SSH_HOST: ExecutionHostId = toSshExecutionHostId('ssh-target-1')
const PAIRED_HOST: ExecutionHostId = toRuntimeExecutionHostId('env-1')
const REPO_UUID = '4d4c4053-6a82-4a7d-9b1c-000000000001'

function makeStore(overrides: Record<string, unknown> = {}): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only the store reads used by describeWindowClaimTitle
  return {
    getRepos: () => [
      {
        id: REPO_UUID,
        path: '/Volumes/drive/code/devenv',
        displayName: 'devenv',
        connectionId: 'ssh-target-1'
      }
    ],
    getSshTargets: () => [{ id: 'ssh-target-1', label: 'my-ssh-host', host: 'remote-box' }],
    ...overrides
  } as unknown as RuntimeStore
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: `${REPO_UUID}::/Volumes/drive/code/devenv`,
    repoId: REPO_UUID,
    path: '/Volumes/drive/code/devenv',
    head: 'abc123',
    branch: 'refs/heads/master',
    isBare: false,
    isMainWorktree: true,
    displayName: '',
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    hostId: SSH_HOST,
    ...overrides
  }
}

describe('describeWindowClaimTitle', () => {
  it('appends the SSH host label when the remote workspace row is found', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: SSH_HOST,
      workspaceKey: `${REPO_UUID}::/Volumes/drive/code/devenv`
    }

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore(),
      pairedServerRows: null,
      collectRows: () => [makeWorktree()]
    })

    expect(title).toBe('devenv · master (my-ssh-host)')
  })

  it('falls back to repo name and path basename with host label instead of raw UUID::path when SSH row is missing', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: SSH_HOST,
      workspaceKey: `${REPO_UUID}::/Volumes/drive/worktrees/feat-auth`
    }

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore(),
      pairedServerRows: null,
      collectRows: () => []
    })

    expect(title).toBe('devenv · feat-auth (my-ssh-host)')
  })

  it('avoids duplicating repo name when fallback path basename matches repo display name', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: SSH_HOST,
      workspaceKey: `${REPO_UUID}::/Volumes/drive/code/devenv`
    }

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore(),
      pairedServerRows: null,
      collectRows: () => []
    })

    expect(title).toBe('devenv (my-ssh-host)')
  })

  it('uses stored worktree displayName with host label when catalog row is absent', () => {
    const worktreeKey = `${REPO_UUID}::/Volumes/drive/worktrees/wt-1`
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: SSH_HOST,
      workspaceKey: worktreeKey
    }

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore({
        getWorktreeMetaForHost: (id: string, hostId: ExecutionHostId) =>
          id === worktreeKey && hostId === SSH_HOST ? { displayName: 'Auth Fix' } : undefined
      }),
      pairedServerRows: null,
      collectRows: () => []
    })

    expect(title).toBe('devenv · Auth Fix (my-ssh-host)')
  })

  it('appends the paired host label when the paired workspace row is found', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: PAIRED_HOST,
      workspaceKey: `${REPO_UUID}::/Volumes/drive/code/devenv`
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double exposes only peekSnapshot used by describeWindowClaimTitle
    const pairedServerRows = {
      peekSnapshot: () => ({
        servers: [{ hostId: PAIRED_HOST, host: { label: 'Mac Studio' }, rows: [] }]
      })
    } as unknown as PairedServerRowsProducer

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore(),
      pairedServerRows,
      collectRows: () => [makeWorktree({ hostId: PAIRED_HOST })]
    })

    expect(title).toBe('devenv · master (Mac Studio)')
  })

  it('uses the saved paired environment name when no paired row is published', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: PAIRED_HOST,
      workspaceKey: `${REPO_UUID}::/Volumes/drive/code/devenv`
    }
    const title = describeWindowClaimTitle({
      claim,
      store: makeStore({ getSettings: () => ({}) }),
      pairedServerRows: null,
      getRuntimeEnvironmentName: () => '  Mac mini  ',
      collectRows: () => [makeWorktree({ hostId: PAIRED_HOST })]
    })

    expect(title).toBe('devenv · master (Mac mini)')
  })

  it('keeps local workspace titles without a host label', () => {
    const claim: WindowClaim = {
      kind: 'workspace',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: `${REPO_UUID}::/code/devenv`
    }

    const title = describeWindowClaimTitle({
      claim,
      store: makeStore({
        getRepos: () => [
          {
            id: REPO_UUID,
            path: '/code/devenv',
            displayName: 'devenv'
          }
        ]
      }),
      pairedServerRows: null,
      collectRows: () => [
        makeWorktree({
          id: `${REPO_UUID}::/code/devenv`,
          path: '/code/devenv',
          hostId: LOCAL_EXECUTION_HOST_ID
        })
      ]
    })

    expect(title).toBe('devenv · master')
  })
})
