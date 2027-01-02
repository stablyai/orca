import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { buildFolderMembership } from './workspace-cleanup-folder-membership'
import { decideWorkspaceCleanups } from './workspace-cleanup-removal-step'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'

vi.mock('../../runtime/hosts/platform-probe/host-descriptor', () => ({
  readCallerStoreInstallationId: vi.fn(async () => 'install-local')
}))

// Fixed names in the shared temp folder can already exist on a machine and hide the missing orca.yaml.
const checkouts = mkdtempSync(join(tmpdir(), 'orca-cleanup-checkouts-'))
afterAll(() => rmSync(checkouts, { recursive: true, force: true }))

function createStubStore(): RuntimeStore {
  const raw = {
    getBots: () => [],
    getBotsWithHome: () => [],
    getAllWorkspaceLineage: () => ({}),
    getAllWorktreeLineage: () => ({}),
    getAllCrossStoreWorkspaceLineage: () => ({}),
    getWorktreeMeta: () => undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by buildFolderMembership.
  return raw as unknown as RuntimeStore
}

function createStubRuntime(): OrcaRuntimeService {
  const raw = {
    parts: {
      host: {
        getLocalProvider: () => ({ listProcesses: async () => [] })
      },
      queries: { listTerminals: async () => ({ terminals: [], truncated: false }) }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the terminal methods read by decideWorkspaceCleanups.
  return raw as unknown as OrcaRuntimeService
}

function summary(worktreeId: string, folderId: string): RuntimeWorktreePsSummary {
  const raw = {
    worktreeId,
    repoId: 'repo-1',
    path: join(checkouts, worktreeId),
    displayName: worktreeId,
    branch: 'feat',
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    isArchived: false,
    createdAt: 0,
    lastActivityAt: 0,
    unverifiableTerminalCount: 0,
    agents: [],
    workspaceLineage: {
      childWorkspaceKey: `worktree:${worktreeId}`,
      parentWorkspaceKey: `folder:${folderId}`,
      capturedAt: 1
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Test fixture with all RuntimeWorktreePsSummary fields inspected by buildFolderMembership.
  return raw as unknown as RuntimeWorktreePsSummary
}

function makeWorkspace(
  row: RuntimeWorktreePsSummary,
  membership: ReturnType<typeof buildFolderMembership>,
  overrides: Partial<WorkspaceCleanupWorkspace> & { clean?: boolean; pinned?: boolean } = {}
): WorkspaceCleanupWorkspace {
  const { clean = true, pinned = false, ...rest } = overrides
  const rawRepo = { id: 'repo-1', path: join(checkouts, 'repo-1'), displayName: 'repo' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal repo fixture with the fields read by getEffectiveHooksFromConfig and ref construction.
  const repo = rawRepo as WorkspaceCleanupWorkspace['repo']
  return {
    ref: {
      worktreeId: row.worktreeId,
      repoId: 'repo-1',
      repoName: 'repo',
      displayName: row.displayName,
      branch: 'feat',
      path: row.path
    },
    repo,
    policy: {
      source: 'global',
      inactiveActionSupported: false,
      rules: {
        botWorkspaces: { enabled: false },
        merged: { enabled: true },
        unchanged: { enabled: false, afterDays: 7 },
        inactive: { enabled: false, afterDays: 30, action: 'delete' },
        automationRuns: { enabled: false },
        orchestrationWorkers: { enabled: false },
        keepWhen: 'uncommitted'
      }
    },
    input: {
      reasons: ['merged'],
      blockers: pinned ? ['pinned'] : [],
      lastActivityAt: 0,
      git: { clean, upstreamAhead: 0, upstreamBehind: 0, checkedAt: 1 }
    },
    paneAgentStates: new Map(),
    removing: false,
    identity: `local|${row.worktreeId}`,
    folderSiblings: membership.siblingsOf(row),
    localFolderKey: membership.localFolderKeyOf(row),
    findPairedHeldFolders: membership.findPairedHeldFolders,
    readPairedFolderChildren: async () => ({ complete: true, children: [] }),
    ...rest
  }
}

describe('workspace cleanup folder-group and paired-host invariants', () => {
  it('holds a removable local folder when a paired child is attached', async () => {
    const store = createStubStore()
    const a = summary('wt-a', 'f-1')
    const membership = buildFolderMembership(store, [a])
    const readPaired = vi.fn(async () => ({
      complete: true,
      children: [
        {
          identity: 'runtime:env-1|wt-remote',
          parentWorkspaceKey: 'folder:f-1',
          parentInstanceId: 'inst-1'
        }
      ]
    }))

    const verdicts = await decideWorkspaceCleanups(
      createStubRuntime(),
      [makeWorkspace(a, membership, { readPairedFolderChildren: readPaired })],
      10_000_000
    )
    expect(readPaired).toHaveBeenCalledTimes(1)
    expect(verdicts[0]).toEqual({
      action: 'keep',
      cause: 'folder-workspace-sibling',
      reason: 'merged'
    })
  })

  it('keeps a checkout whose own orca.yaml adds an archive script and removes one without', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-archive-'))
    try {
      writeFileSync(join(dir, 'orca.yaml'), 'scripts:\n  archive: ./teardown.sh\n')
      const store = createStubStore()
      const scripted = summary('wt-scripted', 'f-1')
      const plain = summary('wt-plain', 'f-2')
      const membership = buildFolderMembership(store, [scripted, plain])
      const workspace = makeWorkspace(scripted, membership)

      const verdicts = await decideWorkspaceCleanups(
        createStubRuntime(),
        [{ ...workspace, ref: { ...workspace.ref, path: dir } }, makeWorkspace(plain, membership)],
        10_000_000
      )

      expect(verdicts[0]).toEqual({ action: 'keep', cause: 'archive-script', reason: 'merged' })
      expect(verdicts[1].action).not.toBe('keep')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['broken', 'scripts:\n  archive: "./teardown.sh\n'],
    ['empty', ''],
    ['not a script', 'scripts:\n  archive:\n    - ./teardown.sh\n'],
    ['after a # on one line', '{"scripts":{"setup":"ci # x","archive":["./teardown.sh"]}}'],
    ['in a second document', 'scripts:\n  setup: a\n---\nscripts:\n  archive: ./teardown.sh\n'],
    ['too long', `scripts:\n  archive: "./teardown.sh ${'x'.repeat(70_000)}"\n`],
    ['UTF-16', Buffer.from('\uFEFFscripts:\n  archive: ./teardown.sh\n', 'utf16le')]
  ])('keeps a checkout whose archive script may be hidden: %s', async (_name, content) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-broken-yaml-'))
    try {
      writeFileSync(join(dir, 'orca.yaml'), content)
      const row = summary('wt-1', 'f-1')
      const workspace = makeWorkspace(row, buildFolderMembership(createStubStore(), [row]))
      const inCheckout = { ...workspace, ref: { ...workspace.ref, path: dir } }
      const inRoot = { ...workspace, repo: { ...workspace.repo, path: dir } }
      const localOnly = {
        ...inRoot,
        repo: {
          ...inRoot.repo,
          hookSettings: {
            mode: 'auto' as const,
            commandSourcePolicy: 'local-only' as const,
            scripts: { setup: '', archive: '' }
          }
        }
      }

      const verdicts = await decideWorkspaceCleanups(
        createStubRuntime(),
        [inCheckout, inRoot, localOnly],
        10_000_000
      )

      const kept = { action: 'keep', cause: 'archive-script', reason: 'merged' }
      expect(verdicts.slice(0, 2)).toEqual([kept, kept])
      expect(verdicts[2].action).toBe('delete')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    ['no orca.yaml', null],
    [
      'an orca.yaml without an archive script',
      'scripts:\n  setup: pnpm run archive:fetch\n  # archive: ./old.sh\n'
    ],
    ['an orca.yaml with a blank archive script', 'scripts:\n  archive: ""\n']
  ])('still cleans a checkout with %s', async (_name, content) => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-no-archive-'))
    try {
      if (content !== null) {
        writeFileSync(join(dir, 'orca.yaml'), content)
      }
      const row = summary('wt-1', 'f-1')
      const workspace = makeWorkspace(row, buildFolderMembership(createStubStore(), [row]))
      const verdicts = await decideWorkspaceCleanups(
        createStubRuntime(),
        [
          {
            ...workspace,
            repo: { ...workspace.repo, path: dir },
            ref: { ...workspace.ref, path: dir }
          }
        ],
        10_000_000
      )
      expect(verdicts[0].action).toBe('delete')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not treat a stored worktree parent as a folder', () => {
    // Recheck listing holds only C; B (parent A) and A exist only in stored lineage.
    const raw = {
      getBots: () => [],
      getBotsWithHome: () => [],
      getAllWorkspaceLineage: () => ({
        'worktree:wt-b': {
          childWorkspaceKey: 'worktree:wt-b',
          parentWorkspaceKey: 'worktree:wt-a',
          capturedAt: 1
        },
        'worktree:wt-c': {
          childWorkspaceKey: 'worktree:wt-c',
          parentWorkspaceKey: 'worktree:wt-b',
          capturedAt: 1
        }
      }),
      getAllWorktreeLineage: () => ({
        'wt-b': { parentWorktreeId: 'wt-a' },
        'wt-c': { parentWorktreeId: 'wt-b' }
      }),
      getAllCrossStoreWorkspaceLineage: () => ({}),
      getWorktreeMeta: () => undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal test double implementing only the RuntimeStore methods read by buildFolderMembership.
    const store = raw as unknown as RuntimeStore
    const c: RuntimeWorktreePsSummary = {
      ...summary('wt-c', 'f-1'),
      workspaceLineage: undefined,
      parentWorktreeId: 'wt-b'
    }
    const membership = buildFolderMembership(store, [c])
    expect(membership.siblingsOf(c)).toEqual([])
    expect(membership.localFolderKeyOf(c)).toBeNull()
  })
})
