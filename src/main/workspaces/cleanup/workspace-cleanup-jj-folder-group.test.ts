import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type * as WorkspaceCleanupRunEvidence from './workspace-cleanup-run-evidence'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'

const { collectWorkspacesMock, terminalActivityMock } = vi.hoisted(() => ({
  collectWorkspacesMock: vi.fn(),
  terminalActivityMock: vi.fn(async (_runtime: unknown, _worktreeId: string) => 'idle')
}))

vi.mock('./workspace-cleanup-run-evidence', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceCleanupRunEvidence>()
  return { ...actual, collectWorkspaceCleanupWorkspaces: collectWorkspacesMock }
})

// Runs during the cleanup decision, after its jj check: the hook lets a test add a marker late.
vi.mock('./workspace-cleanup-terminal-activity', () => ({
  readWorkspaceCleanupTerminalActivity: terminalActivityMock
}))

import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'

const NOW = 1_800_000_000_000
let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cleanup-jj-group-'))
  terminalActivityMock.mockReset().mockResolvedValue('idle')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function folderGroup(names: string[]): WorkspaceCleanupWorkspace[] {
  const identities = names.map((name) => `local|${name}`)
  return names.map((name, index) => {
    const path = join(root, name)
    mkdirSync(path)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture provides all fields read by decideWorkspaceCleanups and removeWorkspacesForCleanup.
    return {
      ref: {
        worktreeId: name,
        repoId: 'repo-1',
        repoName: 'repo',
        displayName: name,
        branch: 'feature',
        path
      },
      identity: identities[index],
      folderSiblings: identities,
      localFolderKey: 'folder:f-1',
      repo: { id: 'repo-1', path: root, displayName: 'repo', badgeColor: '', addedAt: 0 },
      removing: false,
      paneAgentStates: new Map(),
      input: {
        reasons: ['merged'],
        blockers: [],
        lastActivityAt: 0,
        git: { checkedAt: NOW, clean: true, merge: { state: 'merged', via: 'git' } }
      },
      policy: {
        enabled: true,
        rules: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true, afterMinutes: 0 } }
      },
      readPairedFolderChildren: async () => ({ complete: true, children: [] }),
      findPairedHeldFolders: async () => new Set<string>()
    } as unknown as WorkspaceCleanupWorkspace
  })
}

async function runCleanup(
  workspaces: WorkspaceCleanupWorkspace[],
  onRemove: (call: number) => void = () => {},
  freshGroup: WorkspaceCleanupWorkspace[] = workspaces
): Promise<{ outcomes: Record<string, unknown>; removed: number }> {
  collectWorkspacesMock.mockResolvedValue(freshGroup)
  let calls = 0
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removeWorkspacesForCleanup only calls removeManagedWorktree and getExistingOrchestrationDb here.
  const runtime = {
    getExistingOrchestrationDb: () => null,
    removeManagedWorktree: vi.fn(async () => {
      onRemove(calls++)
      return {}
    })
  } as unknown as OrcaRuntimeService
  const results = await removeWorkspacesForCleanup({
    runtime,
    store: partialRuntimeStore({ getGitHubCache: () => ({ pr: {}, issue: {} }) }),
    globalRules: () => ({
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true, afterMinutes: 0 }
    }),
    removals: workspaces.map((workspace) => ({ workspace, ref: workspace.ref, reason: 'merged' })),
    now: () => NOW,
    readAutomationIndex: () => ({
      automationsById: new Map(),
      getRun: () => undefined,
      recurringTargetWorktreeIds: new Set()
    })
  })
  return {
    outcomes: Object.fromEntries(results.map((r) => [r.ref.worktreeId, r.outcome])),
    removed: calls
  }
}

it('keeps the whole folder group when a jj marker appears after the decision', async () => {
  const [a, b] = folderGroup(['a', 'b'])
  terminalActivityMock.mockImplementation(async (_runtime, worktreeId) => {
    if (worktreeId === 'a') {
      mkdirSync(join(a.ref.path, '.jj'))
    }
    return 'idle'
  })

  const { outcomes, removed } = await runCleanup([b, a])

  expect(removed).toBe(0)
  expect(outcomes.a).toMatchObject({ outcome: 'kept', keepCause: 'jujutsu-workspace' })
  expect(outcomes.b).toMatchObject({ outcome: 'kept', keepCause: 'folder-workspace-sibling' })
})

it('keeps the remaining members once one is kept at its own final check', async () => {
  const [a, b, c] = folderGroup(['a', 'b', 'c'])
  // B gains a marker while A is being removed, so only B's own final check can see it.
  const { outcomes, removed } = await runCleanup([a, b, c], (call) => {
    if (call === 0) {
      mkdirSync(join(b.ref.path, '.jj'))
    }
  })

  expect(removed).toBe(1)
  expect(outcomes.a).toMatchObject({ outcome: 'removed' })
  expect(outcomes.b).toMatchObject({ outcome: 'kept', keepCause: 'jujutsu-workspace' })
  expect(outcomes.c).toMatchObject({ outcome: 'kept', keepCause: 'folder-workspace-sibling' })
})

it('holds the planned members when a member that joined the folder later gains a jj marker', async () => {
  const [a, b, c] = folderGroup(['a', 'b', 'c'])
  // C joined after cleanup planned, so it is in the fresh group but not among the removals.
  terminalActivityMock.mockImplementation(async (_runtime, worktreeId) => {
    if (worktreeId === 'c') {
      mkdirSync(join(c.ref.path, '.jj'))
    }
    return 'idle'
  })

  const { outcomes, removed } = await runCleanup([a, b], () => {}, [a, b, c])

  expect(removed).toBe(0)
  expect(outcomes.a).toMatchObject({ outcome: 'kept', keepCause: 'folder-workspace-sibling' })
  expect(outcomes.b).toMatchObject({ outcome: 'kept', keepCause: 'folder-workspace-sibling' })
})
