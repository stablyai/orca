import { expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { summarizeWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import type * as WorkspaceCleanupRunEvidence from './workspace-cleanup-run-evidence'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type * as WorkspaceCleanupTerminalActivity from './workspace-cleanup-terminal-activity'

const { collectWorkspacesMock } = vi.hoisted(() => ({
  collectWorkspacesMock: vi.fn()
}))

vi.mock('./workspace-cleanup-run-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceCleanupRunEvidence>()
  return {
    ...actual,
    collectWorkspaceCleanupWorkspaces: collectWorkspacesMock
  }
})

vi.mock('./workspace-cleanup-terminal-activity', async (importOriginal) => ({
  ...(await importOriginal<typeof WorkspaceCleanupTerminalActivity>()),
  readWorkspaceCleanupTerminalActivity: async () => 'idle'
}))

import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'

it('reports replacementCheckoutAtPath as failed instead of removed in automatic cleanup', async () => {
  const worktreeId = 'repo-1::/tmp/checkout'
  const ref = {
    worktreeId,
    repoId: 'repo-1',
    repoName: 'repo',
    displayName: 'checkout',
    branch: 'feature',
    path: '/tmp/checkout'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides all fields read by decideWorkspaceCleanups and removeWorkspacesForCleanup.
  const workspace = {
    ref,
    identity: worktreeId,
    folderSiblings: [],
    repo: { id: 'repo-1', path: '/tmp/repo', displayName: 'repo', badgeColor: '', addedAt: 0 },
    removing: false,
    paneAgentStates: new Map(),
    input: {
      reasons: ['merged'],
      blockers: [],
      lastActivityAt: 0,
      git: {
        checkedAt: 1_800_000_000_000,
        clean: true,
        merge: { state: 'merged', via: 'git' }
      }
    },
    policy: {
      enabled: true,
      rules: {
        ...getDefaultWorkspaceCleanupRules(),
        merged: { enabled: true, afterMinutes: 0 }
      }
    },
    readPairedFolderChildren: async () => new Map(),
    findPairedHeldFolders: async () => new Set<string>()
  } as unknown as WorkspaceCleanupWorkspace

  collectWorkspacesMock.mockResolvedValue([workspace])

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removeWorkspacesForCleanup only calls removeManagedWorktree and getExistingOrchestrationDb here.
  const runtime = {
    getExistingOrchestrationDb: () => null,
    removeManagedWorktree: vi.fn(async () => ({ replacementCheckoutAtPath: true }))
  } as unknown as OrcaRuntimeService

  const results = await removeWorkspacesForCleanup({
    runtime,
    store: partialRuntimeStore({ getGitHubCache: () => ({ pr: {}, issue: {} }) }),
    globalRules: () => ({
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true, afterMinutes: 0 }
    }),
    removals: [{ workspace, ref, reason: 'merged' }],
    now: () => 1_800_000_000_000,
    readAutomationIndex: () => ({
      status: 'ok',
      automationsById: new Map(),
      getRun: () => undefined,
      readRun: () => ({ status: 'ok', run: undefined }),
      recurringTargetWorktreeIds: new Set()
    })
  })

  expect(results).toHaveLength(1)
  expect(results[0].outcome).toEqual({
    outcome: 'failed',
    reason: 'merged',
    error: 'A replacement checkout appeared at this path, so the workspace was kept.'
  })

  const rows: WorkspaceCleanupRunRow[] = results.map(({ ref: rowRef, reason, outcome }) => ({
    ...rowRef,
    reason,
    sizeBytes: 4096,
    ...outcome
  }))
  const run = summarizeWorkspaceCleanupRun({
    id: 'run-1',
    trigger: 'run-now',
    startedAt: 1,
    finishedAt: 2,
    rows
  })
  expect(run.counts).toEqual({ removed: 0, archived: 0, kept: 0, failed: 1 })
  expect(run.freedBytes).toBe(0)
})
