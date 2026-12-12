// Older clients read force-delete refusals as English text, so real emitters must keep these exact
// bytes, and the renderer classifier must recognize each one. Literals are historical, not imported.
import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test-user-data', getVersion: () => '0.0.0' },
  ipcMain: { handle: vi.fn() }
}))

import { classifyPreservedBranchForceDeleteRefusal } from '../../../shared/git/branches/preserved-branch-force-delete-refusal'
import type { Repo } from '../../../shared/repository/repo-types'
import { preservedBranchCleanupScopeKey } from '../../../shared/git/branches/preserved-branch-cleanup'
import { forceDeleteLocalBranch } from '../../git/worktrees/removal/worktree-branch-removal'
import {
  getPreservedBranchCleanupTarget,
  preservedBranchCleanupByScope,
  rememberPreservedBranchCleanupTarget
} from '../../ipc/worktrees/removal/preserved-branch-cleanup'
import { registerWorktreeForgetHandlers } from '../../ipc/worktrees/removal/register-worktree-forget-handlers'
import type { WorktreeIpcContext } from '../../ipc/worktrees/worktree-ipc-context'
import type { IpcHandleListener } from '../../ipc/lazy-ipc-handle-group'
import { resolvePairedCallerHostId } from '../rpc/methods/pairing/paired-caller-host-id'
import { mapRuntimeError } from '../rpc/responses/rpc-response'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { RuntimePreservedBranchCleanup } from './runtime-preserved-branch-cleanup'
import {
  forceDeletePreservedBranch,
  type PreservedBranchCleanupTarget
} from './runtime-preserved-branch-force-delete'

const WORKTREE_ID = 'repo1::/tmp/wt'
const SELECTOR = `id:${WORKTREE_ID}`

async function rejection(run: () => unknown): Promise<string> {
  try {
    await run()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  throw new Error('expected a refusal')
}

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo1',
    path: '/a',
    displayName: 'repo',
    badgeColor: '#fff',
    addedAt: 1,
    ...overrides
  }
}

function storeWith(repos: Repo[]): RuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusals under test read only getRepos and getRepo.
  return {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id)
  } as unknown as RuntimeStore
}

function lazyChunkRefusal(repos: Repo[]): Promise<string> {
  const target: PreservedBranchCleanupTarget = {
    worktreeId: WORKTREE_ID,
    branchName: 'b',
    head: 'h'
  }
  const targets = new Map([[preservedBranchCleanupScopeKey({ worktreeId: WORKTREE_ID }), target]])
  return rejection(() =>
    forceDeletePreservedBranch(targets, storeWith(repos), SELECTOR, 'b', 'h', undefined, () => {})
  )
}

async function ipcHandlerRefusal(repos: Repo[]): Promise<string> {
  const handlers = new Map<string, IpcHandleListener>()
  registerWorktreeForgetHandlers(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusals under test read only store.getRepos and store.getRepo.
    { store: storeWith(repos) } as unknown as WorktreeIpcContext,
    { handle: (channel, listener) => handlers.set(channel, listener) }
  )
  rememberPreservedBranchCleanupTarget(
    WORKTREE_ID,
    'local',
    { preservedBranch: { branchName: 'b', head: 'h' } },
    undefined,
    undefined
  )
  try {
    return await rejection(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never reads its event.
      handlers.get('worktrees:forceDeletePreservedBranch')?.({} as IpcMainInvokeEvent, {
        worktreeId: WORKTREE_ID,
        branchName: 'b',
        expectedHead: 'h',
        hostId: 'local'
      })
    )
  } finally {
    preservedBranchCleanupByScope.clear()
  }
}

const folderRepo = makeRepo({ path: '/tmp/repo', kind: 'folder' })

describe('force-delete refusal wire English', () => {
  it.each([
    [
      'S8 invalid branch',
      () => rejection(() => forceDeleteLocalBranch('/r', '', 'h')),
      'Invalid branch name',
      'invalid_branch_name'
    ],
    [
      'S9 missing saved commit',
      () => rejection(() => forceDeleteLocalBranch('/r', 'b', '')),
      'Cannot force-delete local branch "b" without the commit Git preserved.',
      'missing_saved_commit'
    ],
    [
      'S1 IPC registry',
      () => rejection(() => getPreservedBranchCleanupTarget(WORKTREE_ID, 'b', 'h', 'local')),
      'No preserved branch cleanup is pending for "b".',
      'cleanup_not_pending'
    ],
    [
      'S1 lazy chunk',
      () =>
        rejection(() =>
          forceDeletePreservedBranch(
            new Map(),
            storeWith([]),
            SELECTOR,
            'b',
            'h',
            undefined,
            () => {}
          )
        ),
      'No preserved branch cleanup is pending for "b".',
      'cleanup_not_pending'
    ],
    [
      'S2 lazy chunk',
      () =>
        lazyChunkRefusal([
          makeRepo({ path: '/a' }),
          makeRepo({ path: '/b', executionHostId: 'runtime:env1' })
        ]),
      `Workspace identity is ambiguous across hosts: ${WORKTREE_ID}. Retry with an explicit host.`,
      'host_ambiguous'
    ],
    [
      'S2 paired caller',
      () =>
        rejection(() =>
          resolvePairedCallerHostId(
            () => [
              makeRepo({ path: '/a' }),
              makeRepo({ path: '/b', executionHostId: 'runtime:env1' })
            ],
            SELECTOR,
            'runtime:env1'
          )
        ),
      `Workspace identity is ambiguous across hosts: ${SELECTOR}. Retry with an explicit host.`,
      'host_ambiguous'
    ],
    ['S3 lazy chunk', () => lazyChunkRefusal([]), 'repo_not_found', 'project_unavailable'],
    [
      'S4 lazy chunk',
      () => lazyChunkRefusal([folderRepo]),
      'Folder workspaces do not have local Git branches.',
      'folder_workspace'
    ],
    [
      'S6 eager runtime',
      () =>
        rejection(() =>
          new RuntimePreservedBranchCleanup(() => null).forceDelete(SELECTOR, 'b', 'h')
        ),
      'runtime_unavailable',
      'runtime_unavailable'
    ],
    ['S3 IPC handler', () => ipcHandlerRefusal([]), 'Repo not found: repo1', 'project_unavailable'],
    [
      'S4 IPC handler',
      () => ipcHandlerRefusal([folderRepo]),
      'Folder workspaces do not have local Git branches.',
      'folder_workspace'
    ]
  ])('%s', async (_name, emit, literal, code) => {
    expect(await emit()).toBe(literal)
    expect(classifyPreservedBranchForceDeleteRefusal(literal, 'b')).toBe(code)
  })

  it('reaches clients over RPC with unchanged codes and bytes', () => {
    const notPending = 'No preserved branch cleanup is pending for "b".'
    expect(mapRuntimeError('req', { runtimeId: 'rt' }, new Error(notPending)).error).toEqual({
      code: 'runtime_error',
      message: notPending
    })
    expect(mapRuntimeError('req', { runtimeId: 'rt' }, new Error('repo_not_found')).error).toEqual({
      code: 'repo_not_found',
      message: 'repo_not_found'
    })
  })

  it.each([
    [
      'a branch that embeds slot or token text',
      'Local branch "x<reason/>: runtime_unavailable" is checked out in another worktree.',
      'x<reason/>: runtime_unavailable',
      'branch_checked_out'
    ],
    [
      'a repo id equal to a token',
      'Repo not found: runtime_unavailable',
      'b',
      'project_unavailable'
    ],
    ['Git stderr ending in a token', 'fatal: x\nrepo_not_found', 'b', null],
    ['another branch', 'No preserved branch cleanup is pending for "c".', 'b', null],
    [
      'S14',
      'Workspace identity is ambiguous across hosts. Refresh projects and try again.',
      'b',
      null
    ]
  ])('classifies %s exactly', (_name, detail, branch, code) => {
    expect(classifyPreservedBranchForceDeleteRefusal(detail, branch)).toBe(code)
  })
})
