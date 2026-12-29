// Workspaces a person confirmed in the cleanup dialog are deleted even while scheduled runs may not.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

const ref = {
  worktreeId: 'repo-1::/tmp/checkout',
  repoId: 'repo-1',
  repoName: 'repo',
  displayName: 'checkout',
  branch: 'feature',
  path: '/tmp/checkout'
}

vi.mock('./workspace-cleanup-removal-sizes', () => ({ measureRemovalSizes: async () => {} }))
vi.mock('./workspace-cleanup-enabled-rules', async (original) => ({
  ...(await original<object>()),
  evaluateWorkspaceCleanupPass: async () => [
    {
      workspace: { ref, localFolderKey: null, folderSiblings: [] },
      ref,
      evaluation: { action: 'delete', reason: 'merged' }
    }
  ]
}))
vi.mock('./workspace-cleanup-removal-step', () => ({
  removeWorkspacesForCleanup: async ({
    removals
  }: {
    removals: { ref: unknown; reason: string; mayDelete: () => boolean }[]
  }) =>
    removals.map(({ ref: removed, reason, mayDelete }) => ({
      ref: removed,
      reason,
      outcome: { outcome: mayDelete() ? 'removed' : 'kept' }
    }))
}))

import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-cleanup-confirmed-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
})

it('deletes a confirmed selection with unattended deletion off', async () => {
  const rules = getDefaultWorkspaceCleanupRules()
  let settings: Record<string, unknown> = {
    workspaceCleanupPolicy: rules,
    workspaceCleanupUnattendedDeletion: false
  }
  const store = partialRuntimeStore({
    getProjects: () => [],
    getRepos: () => [],
    getSettings: () => settings,
    updateSettingsAndFlush: async (
      updates: Record<string, unknown>,
      options?: { shouldUpdate?: (current: never) => boolean }
    ) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only the cleanup policy.
      if (options?.shouldUpdate?.(settings as never) !== false) {
        settings = { ...settings, ...updates }
      }
    }
  } as never)
  const runner = new WorkspaceCleanupRunner({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluation and removal are stubbed, so only the events are used.
    runtime: {
      parts: {
        events: {
          clientEvents: { on: () => () => {} },
          notifyWorkspaceCleanupRunFinished: () => {}
        }
      }
    } as unknown as OrcaRuntimeService,
    store,
    historyDirectory: root
  })

  expect(
    await runner.applyRules({
      expectedRules: rules,
      rules: { ...rules, merged: { enabled: true } },
      worktreeIds: [ref.worktreeId],
      timeoutMs: 60_000
    })
  ).toMatchObject({ status: 'done', deleted: 1, kept: 0 })
})
