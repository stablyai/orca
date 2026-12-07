import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type {
  WorkspaceCleanupRun,
  WorkspaceCleanupRunTrigger
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DecidedCleanupWorkspace } from './workspace-cleanup-enabled-rules'
import type * as RunEvidence from './workspace-cleanup-run-evidence'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

// The re-check reads evidence asynchronously; the person may flip the switch while it runs.
const recheck = vi.hoisted(() => ({ workspaces: [] as unknown[], during: () => {} }))

vi.mock('./workspace-cleanup-run-evidence', async (importOriginal) => ({
  ...(await importOriginal<typeof RunEvidence>()),
  collectWorkspaceCleanupWorkspaces: async () => {
    recheck.during()
    return recheck.workspaces
  }
}))
vi.mock('./workspace-cleanup-terminal-activity', () => ({
  readWorkspaceCleanupTerminalActivity: async () => 'idle'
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
  recheck.during = () => {}
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const NOW = 1_800_000_000_000
const rules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true, afterMinutes: 0 } }
const ref = {
  worktreeId: 'repo-1::/tmp/checkout',
  repoId: 'repo-1',
  repoName: 'repo',
  displayName: 'checkout',
  branch: 'feature',
  path: '/tmp/checkout'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture provides every field the re-check and checked deletion read.
const workspace = {
  ref,
  identity: ref.worktreeId,
  folderSiblings: [],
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

/** Runs one pass with the switch on at partition time; `switchOffMidRun` turns it off during the re-check. */
async function runPass(
  trigger: WorkspaceCleanupRunTrigger,
  options: { optedIn: boolean; switchOffMidRun: boolean }
): Promise<{ run: WorkspaceCleanupRun; deleted: string[] }> {
  const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-midrun-'))
  directories.push(historyDirectory)
  const settings = {
    workspaceCleanupPolicy: rules,
    workspaceCleanupUnattendedDeletion: options.optedIn
  }
  if (options.switchOffMidRun) {
    recheck.during = () => {
      settings.workspaceCleanupUnattendedDeletion = false
    }
  }
  recheck.workspaces = [workspace]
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
      onClientEvent: () => () => {},
      notifyWorkspaceCleanupRunFinished: () => {},
      getExistingOrchestrationDb: () => null,
      removeManagedWorktree: async (selector: string) => {
        deleted.push(selector)
        return {}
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
  internals.evaluate = async () => [
    { workspace, ref, evaluation: { action: 'delete', reason: 'merged' } }
  ]
  const run = await internals.execute(trigger)
  return { run, deleted }
}

it('holds a scheduled removal when the switch goes off after the run selected it', async () => {
  const { run, deleted } = await runPass('hourly', { optedIn: true, switchOffMidRun: true })
  expect(deleted).toEqual([])
  expect(run.rows).toEqual([
    { ...ref, outcome: 'kept', reason: 'merged', keepCause: 'unattended-deletion-off' }
  ])
  expect(run.counts.removed).toBe(0)
})

it('still deletes when the switch stays on, and on a run the person started', async () => {
  const scheduled = await runPass('hourly', { optedIn: true, switchOffMidRun: false })
  expect(scheduled.deleted).toEqual([`id:${ref.worktreeId}`])
  expect(scheduled.run.rows.map((row) => row.outcome)).toEqual(['removed'])
  for (const trigger of ['run-now', 'cli'] as const) {
    const started = await runPass(trigger, { optedIn: false, switchOffMidRun: true })
    expect(started.deleted, trigger).toEqual([`id:${ref.worktreeId}`])
    expect(
      started.run.rows.map((row) => row.outcome),
      trigger
    ).toEqual(['removed'])
  }
})
