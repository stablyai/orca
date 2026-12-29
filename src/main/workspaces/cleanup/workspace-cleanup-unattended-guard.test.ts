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
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createWorkspaceCleanupRunRecorder,
  type DecidedCleanupWorkspace
} from './workspace-cleanup-enabled-rules'
import type * as RemovalStep from './workspace-cleanup-removal-step'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

const removed = vi.hoisted(() => ({ calls: [] as number[] }))

vi.mock('./workspace-cleanup-removal-step', async (importOriginal) => ({
  ...(await importOriginal<typeof RemovalStep>()),
  removeWorkspacesForCleanup: async (args: { removals: readonly unknown[] }) => {
    removed.calls.push(args.removals.length)
    return []
  }
}))
vi.mock('./workspace-cleanup-removal-sizes', () => ({ measureRemovalSizes: async () => {} }))

const directories: string[] = []
afterEach(() => {
  removed.calls = []
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const ref = {
  worktreeId: 'repo-1::/work/agent-1',
  repoId: 'repo-1',
  repoName: 'app',
  displayName: 'agent-1',
  branch: 'agent-1',
  path: '/work/agent-1'
}

async function runOnce(
  trigger: WorkspaceCleanupRunTrigger,
  unattendedDeletion: unknown
): Promise<WorkspaceCleanupRun> {
  const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-guard-'))
  directories.push(historyDirectory)
  const store = partialRuntimeStore({
    getRepos: () => [],
    getSettings: () => ({
      workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules(),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stands in for a settings file holding a value of the wrong type.
      workspaceCleanupUnattendedDeletion: unattendedDeletion as boolean
    })
  })
  const runner = new WorkspaceCleanupRunner({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run only reads these members.
    runtime: {
      parts: {
        events: {
          clientEvents: { on: () => () => {} },
          notifyWorkspaceCleanupRunFinished: () => {}
        }
      }
    } as unknown as OrcaRuntimeService,
    store,
    historyDirectory
  })
  const decided: DecidedCleanupWorkspace[] = [
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the removal step is mocked, so the workspace evidence is never read.
      workspace: {} as DecidedCleanupWorkspace['workspace'],
      ref,
      evaluation: { action: 'delete', reason: 'orchestration-worker' }
    }
  ]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives the private pass with a verdict the evaluator already reached.
  const internals = runner as unknown as {
    enabledRules: Set<string>
    evaluate: () => Promise<DecidedCleanupWorkspace[]>
    execute: (trigger: WorkspaceCleanupRunTrigger) => Promise<WorkspaceCleanupRun>
  }
  internals.enabledRules = new Set(['repo-1:orchestrationWorkers'])
  internals.evaluate = async () => decided
  return internals.execute(trigger)
}

it('records a removal the switch held once, not on every scheduled run', async () => {
  const store = partialRuntimeStore({
    getRepos: () => [],
    getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() })
  })
  for (const trigger of ['startup', 'hourly'] as const) {
    const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-receipts-'))
    directories.push(historyDirectory)
    const record = createWorkspaceCleanupRunRecorder(store, historyDirectory)
    const run = await runOnce(trigger, false)
    expect(run.rows.map((row) => row.keepCause)).toEqual(['unattended-deletion-off'])
    expect(await record(run), `${trigger} first`).toBe(true)
    expect(await record(await runOnce(trigger, false)), `${trigger} repeat`).toBe(false)
  }
  const historyDirectory = mkdtempSync(join(tmpdir(), 'orca-cleanup-receipts-'))
  directories.push(historyDirectory)
  const record = createWorkspaceCleanupRunRecorder(store, historyDirectory)
  const afterRuleChange = await runOnce('settings', false)
  expect(await record(afterRuleChange)).toBe(true)
  expect(await record(afterRuleChange)).toBe(true)
})

it('deletes on an unattended run only when the person opted in; a run they start always may', async () => {
  const triggers: WorkspaceCleanupRunTrigger[] = ['startup', 'hourly', 'settings', 'run-now', 'cli']
  for (const trigger of triggers) {
    for (const setting of [undefined, false, 'true', 1, true]) {
      removed.calls = []
      const run = await runOnce(trigger, setting)
      const mayDelete = trigger === 'run-now' || trigger === 'cli' || setting === true
      expect(removed.calls, `${trigger} with ${String(setting)}`).toEqual([mayDelete ? 1 : 0])
      expect(run.rows.filter((row) => row.keepCause === 'unattended-deletion-off')).toHaveLength(
        mayDelete ? 0 : 1
      )
    }
  }
})
