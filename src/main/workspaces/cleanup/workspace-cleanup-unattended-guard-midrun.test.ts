import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '#shared/workspace-cleanup/workspace-cleanup-run'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type * as WorktreeRecords from '../../git/worktrees/catalog/worktree-list-from-records'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import type { DecidedCleanupWorkspace } from './workspace-cleanup-enabled-rules'
import type * as RunEvidence from './workspace-cleanup-run-evidence'
import type * as GitEvidence from './scan/workspace-cleanup-git-evidence'
import type * as TerminalActivity from './workspace-cleanup-terminal-activity'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const recheck = vi.hoisted(() => ({ workspaces: [] as unknown[] }))

vi.mock('./workspace-cleanup-run-evidence', async (importOriginal) => ({
  ...(await importOriginal<typeof RunEvidence>()),
  collectWorkspaceCleanupWorkspaces: async () => recheck.workspaces
}))
vi.mock('./workspace-cleanup-terminal-activity', async (importOriginal) => ({
  ...(await importOriginal<typeof TerminalActivity>()),
  readWorkspaceCleanupTerminalActivity: async () => 'idle',
  readWorkspaceCleanupRemovalEvidence: async () => null
}))
vi.mock('./scan/workspace-cleanup-git-evidence', async (importOriginal) => ({
  ...(await importOriginal<typeof GitEvidence>()),
  checkCleanupHiddenEdits: async () => null
}))
// The made-up repo path has no checkout to read, which would hold every unattended removal.
vi.mock('../../git/worktrees/catalog/worktree-list-from-records', async (importOriginal) => ({
  ...(await importOriginal<typeof WorktreeRecords>()),
  mayWorktreeWorkStartDistro: async () => false
}))
vi.mock('./workspace-cleanup-removal-sizes', () => ({ measureRemovalSizes: async () => {} }))
// Keeps the test independent of chat databases in this machine's real profile.
vi.mock('./workspace-cleanup-bot-usage-limit', () => ({
  createBotUsageLimitHoldChecker: () => ({
    coldReadsUsed: () => 0,
    dispose: () => {},
    checkWorkspace: async () => 'none'
  })
}))

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const NOW = 1_800_000_000_000
const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true, afterMinutes: 0 } }
const UNATTENDED = ['startup', 'hourly', 'settings'] as const

function makeWorkspace(name: string, localFolderKey?: string): WorkspaceCleanupWorkspace {
  const ref = {
    worktreeId: `repo-1::/tmp/${name}`,
    repoId: 'repo-1',
    repoName: 'repo',
    displayName: name,
    branch: name,
    path: `/tmp/${name}`
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture provides every field the re-check and checked deletion read.
  return {
    ref,
    identity: ref.worktreeId,
    folderSiblings: [],
    localFolderKey,
    repo: { id: 'repo-1', path: '/tmp/repo', displayName: 'repo', badgeColor: '', addedAt: 0 },
    removing: false,
    paneAgentStates: new Map(),
    input: {
      reasons: ['merged'],
      blockers: [],
      lastActivityAt: 0,
      git: { checkedAt: NOW, clean: true, merge: { state: 'merged', via: 'git' } }
    },
    policy: { enabled: true, rules },
    readPairedFolderChildren: async () => new Map(),
    findPairedHeldFolders: async () => new Set<string>()
  } as unknown as WorkspaceCleanupWorkspace
}

/** When the person turns the switch off: never, during the checked deletion's own evidence reads
 * (after the re-check passed, so only the final guard can refuse), while the first removal waits its
 * turn (after its first guard read), or right after the first removal. */
type SwitchOff = 'never' | 'before-first-removal' | 'while-queued' | 'after-first-removal'

/** Runs one pass over `workspaces`, all selected for deletion while the switch is `optedIn`. */
async function runPass(
  trigger: WorkspaceCleanupRunTrigger,
  workspaces: readonly WorkspaceCleanupWorkspace[],
  options: { optedIn: boolean; switchOff: SwitchOff }
): Promise<{ run: WorkspaceCleanupRun; deleted: string[] }> {
  const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-midrun-'))
  directories.push(historyDirectory)
  const settings = {
    workspaceCleanupPolicy: rules,
    workspaceCleanupUnattendedDeletion: options.optedIn
  }
  const turnOff = (when: SwitchOff) => {
    if (options.switchOff === when) {
      settings.workspaceCleanupUnattendedDeletion = false
    }
  }
  recheck.workspaces = [...workspaces]
  const deleted: string[] = []
  const store = partialRuntimeStore({
    getRepos: () => [],
    getSettings: () => ({ ...settings }),
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    listAutomations: () => [],
    listAutomationRuns: () => []
  })
  const runner = new WorkspaceCleanupRunner({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pass only reads these members.
    runtime: {
      parts: {
        events: {
          clientEvents: { on: () => () => {} },
          notifyWorkspaceCleanupRunFinished: () => {}
        },
        bots: {},
        orchestration: {
          getExistingOrchestrationDb: () => {
            turnOff('before-first-removal')
            return null
          }
        },
        queries: {
          listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false })
        },
        workspaces: {
          workspaceLifecycle: new WorkspaceLifecycleQueue(),
          removeManagedWorktree: async (
            selector: string,
            removal: { beforePtyStop: () => Promise<void> }
          ) => {
            if (options.switchOff === 'while-queued') {
              turnOff('while-queued')
              await removal.beforePtyStop()
            }
            deleted.push(selector)
            turnOff('after-first-removal')
            return {}
          }
        }
      }
    } as unknown as OrcaRuntimeService,
    store,
    historyDirectory
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives the private pass with a verdict the evaluator already reached.
  const internals = runner as unknown as {
    enabledRules: Set<string>
    evaluate: () => Promise<DecidedCleanupWorkspace[]>
    execute: (trigger: WorkspaceCleanupRunTrigger) => Promise<WorkspaceCleanupRun>
  }
  internals.enabledRules = new Set(['repo-1:merged'])
  internals.evaluate = async () =>
    workspaces.map((workspace) => ({
      workspace,
      ref: workspace.ref,
      evaluation: { action: 'delete', reason: 'merged' } as const
    }))
  const run = await internals.execute(trigger)
  return { run, deleted }
}

it('holds a scheduled removal when the switch goes off after the run selected it', async () => {
  const workspace = makeWorkspace('checkout')
  for (const trigger of UNATTENDED) {
    const { run, deleted } = await runPass(trigger, [workspace], {
      optedIn: true,
      switchOff: 'before-first-removal'
    })
    expect(deleted, trigger).toEqual([])
    expect(run.rows, trigger).toEqual([
      { ...workspace.ref, outcome: 'kept', reason: 'merged', keepCause: 'unattended-deletion-off' }
    ])
    expect(run.counts, trigger).toEqual({ removed: 0, archived: 0, kept: 1, failed: 0 })
  }
})

it('holds the rest of a standalone batch once the switch goes off', async () => {
  const deep = makeWorkspace('a/deep')
  const shallow = makeWorkspace('b')
  const { run, deleted } = await runPass('hourly', [deep, shallow], {
    optedIn: true,
    switchOff: 'after-first-removal'
  })
  expect(deleted).toEqual([`id:${deep.ref.worktreeId}`])
  expect(run.rows.map((row) => [row.displayName, row.outcome, row.keepCause])).toEqual([
    ['a/deep', 'removed', undefined],
    ['b', 'kept', 'unattended-deletion-off']
  ])
  expect(run.counts.kept).toBe(1)
})

it('never leaves a folder workspace half removed when the switch goes off mid-group', async () => {
  const members = [makeWorkspace('folder/a', 'folder-1'), makeWorkspace('folder/b', 'folder-1')]
  const finished = await runPass('hourly', members, {
    optedIn: true,
    switchOff: 'after-first-removal'
  })
  expect(finished.deleted).toHaveLength(2)
  expect(finished.run.counts).toEqual({ removed: 2, archived: 0, kept: 0, failed: 0 })

  for (const switchOff of ['before-first-removal', 'while-queued'] as const) {
    const held = await runPass('hourly', members, { optedIn: true, switchOff })
    expect(held.deleted, switchOff).toEqual([])
    expect(
      held.run.rows.map((row) => row.keepCause),
      switchOff
    ).toEqual(['unattended-deletion-off', 'unattended-deletion-off'])
    expect(held.run.counts, switchOff).toEqual({ removed: 0, archived: 0, kept: 2, failed: 0 })
  }
})

it('still deletes when the switch stays on, and on a run the person started', async () => {
  const workspace = makeWorkspace('checkout')
  const scheduled = await runPass('hourly', [workspace], { optedIn: true, switchOff: 'never' })
  expect(scheduled.deleted).toEqual([`id:${workspace.ref.worktreeId}`])
  expect(scheduled.run.counts).toEqual({ removed: 1, archived: 0, kept: 0, failed: 0 })
  // A person-started run ignores the switch: off from the start, or turned off right before removal.
  for (const trigger of ['run-now', 'cli'] as const) {
    for (const optedIn of [false, true]) {
      const started = await runPass(trigger, [workspace], {
        optedIn,
        switchOff: optedIn ? 'before-first-removal' : 'never'
      })
      expect(started.deleted, `${trigger} ${optedIn}`).toEqual([`id:${workspace.ref.worktreeId}`])
      expect(started.run.counts, `${trigger} ${optedIn}`).toEqual({
        removed: 1,
        archived: 0,
        kept: 0,
        failed: 0
      })
    }
  }
})
