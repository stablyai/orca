import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { storeWith } from '../automation-launch.test-fixture'
import { resolveAutomationRunTarget } from './run-target-resolution'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-run-target-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('runs in the selected worktree, and in the project root when each run creates one', async () => {
  const existing = await storeWith({ workspaceId: 'r1::/worktrees/feature' })
  expect(existing.automation.runContext).toMatchObject({ repoId: 'r1', path: '/repo' })
  expect(resolveAutomationRunTarget(existing.store, existing.automation)).toMatchObject({
    ok: true,
    cwd: '/worktrees/feature'
  })

  const perRun = existing.store.createAutomation({
    ...existing.automation,
    workspaceMode: 'new_per_run',
    workspaceId: null
  })
  expect(resolveAutomationRunTarget(existing.store, perRun)).toMatchObject({
    ok: true,
    cwd: '/repo'
  })
})

const remoteFolder: FolderWorkspace = {
  id: 'elsewhere',
  projectGroupId: 'g1',
  name: 'elsewhere',
  folderPath: '/remote/folder',
  connectionId: 'ssh-1',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}

it('refuses a command whose folder workspace is on another host, while a precheck falls back', async () => {
  const { store, automation } = await storeWith({ workspaceId: 'folder:elsewhere' })
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([remoteFolder])

  expect(resolveAutomationRunTarget(store, automation)).toMatchObject({ ok: true, cwd: '/repo' })
  expect(
    resolveAutomationRunTarget(store, {
      ...automation,
      command: { command: 'true', timeoutSeconds: 10 }
    })
  ).toMatchObject({ ok: false })
})
