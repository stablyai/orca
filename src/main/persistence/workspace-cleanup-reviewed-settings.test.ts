import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsUpdate } from '../../shared/rpc-contract/client-ui/client-settings-params'
import {
  getDefaultWorkspaceCleanupRules,
  WORKSPACE_CLEANUP_RULES_CHANGED
} from '../../shared/workspace-cleanup/workspace-cleanup-policy'
import { buildRuntimeClientSettingsPatch } from '../runtime/client/settings/runtime-client-settings-shape'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'
import { pinWorkspaceCleanupReviewedWorktrees } from '../workspaces/cleanup/workspace-cleanup-reviewed-pins'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

afterEach(async () => {
  await closeTestStores()
  if (testState.dir) {
    rmSync(testState.dir, { recursive: true, force: true })
  }
})

it('fences every reviewed pin by policy and native host before persisting while retaining earlier safety holds', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-reviewed-pins-'))
  const rules = getDefaultWorkspaceCleanupRules()
  writeDataFile({
    schemaVersion: 1,
    settings: { workspaceCleanupPolicy: rules },
    repos: [
      { id: 'r', path: '/fixture', displayName: 'Native', badgeColor: '', addedAt: 1 },
      {
        id: 'foreign',
        path: '/remote',
        displayName: 'Remote',
        badgeColor: '',
        addedAt: 1,
        executionHostId: 'ssh:paired'
      }
    ]
  })
  const store = createStore()
  const first = 'r::/fixture/first'
  const second = 'r::/fixture/second'
  const held = 'r::/fixture/held'
  const native = (id: string) => hostWorktreeTarget({ id, hostId: 'local' })
  store.setWorktreeMeta(native(first), { isPinned: false })
  store.setWorktreeMeta(native(second), { isPinned: false })
  store.setWorktreeMeta(native(held), { isPinned: true })
  store.setWorktreeMeta(hostWorktreeTarget({ id: first, hostId: 'ssh:paired' }), {
    isPinned: false
  })
  expect(() =>
    pinWorkspaceCleanupReviewedWorktrees(store, [first, 'foreign::/remote/work'], rules)
  ).toThrow('not owned by this cleanup host')
  expect(store.getWorktreeMetaForHost(first, 'local')?.isPinned).toBe(false)
  const changed = { ...rules, inactive: { ...rules.inactive, afterDays: 90 } }
  expect(() =>
    pinWorkspaceCleanupReviewedWorktrees(
      {
        getSettings: () => store.getSettings(),
        getRepos: () => store.getRepos(),
        getWorktreeMetaForHost: (id, host) => store.getWorktreeMetaForHost(id, host),
        setWorktreeMeta: (target, updates) => {
          const result = store.setWorktreeMeta(target, updates)
          if (target.id === first) {
            store.updateSettings({ workspaceCleanupPolicy: changed })
          }
          return result
        }
      },
      [first, second],
      rules
    )
  ).toThrow(WORKSPACE_CLEANUP_RULES_CHANGED)
  await store.flushAsync()
  await closeTestStores()
  const reopened = createStore()
  expect(reopened.getSettings().workspaceCleanupPolicy?.inactive.afterDays).toBe(90)
  expect(reopened.getWorktreeMetaForHost(first, 'local')?.isPinned).toBe(true)
  expect(reopened.getWorktreeMetaForHost(second, 'local')?.isPinned).toBe(false)
  expect(reopened.getWorktreeMetaForHost(held, 'local')?.isPinned).toBe(true)
  expect(reopened.getWorktreeMetaForHost(first, 'ssh:paired')?.isPinned).toBe(false)
})

it('rejects a reviewed settings save after another client changes its basis while selected workspaces are being kept', async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-cleanup-rule-cas-'))
  const rules = {
    ...getDefaultWorkspaceCleanupRules(),
    inactive: { enabled: true, afterDays: 14, action: 'delete' as const, discardLocalChanges: true }
  }
  writeDataFile({ schemaVersion: 1, settings: { workspaceCleanupPolicy: rules } })
  const store = createStore()
  const reviewed = structuredClone(store.getSettings().workspaceCleanupPolicy!)
  const draft = { ...reviewed, inactive: { ...reviewed.inactive, afterDays: 7 } }
  let finishPin: () => void = () => {}
  const pin = new Promise<void>((resolve) => {
    finishPin = resolve
  })
  const pending = (async () => {
    await pin
    return store.updateSettings(
      buildRuntimeClientSettingsPatch(
        store.getSettings(),
        SettingsUpdate.parse({
          workspaceCleanupPolicy: draft,
          expectedWorkspaceCleanupPolicy: reviewed
        }),
        process.platform
      )
    )
  })()
  const changed = { ...reviewed, inactive: { ...reviewed.inactive, afterDays: 90 } }
  store.updateSettings({ workspaceCleanupPolicy: changed })
  finishPin()
  await expect(pending).rejects.toThrow(WORKSPACE_CLEANUP_RULES_CHANGED)
  expect(store.getSettings().workspaceCleanupPolicy?.inactive.afterDays).toBe(90)
  await store.flushAsync()
  await closeTestStores()
  const reopened = createStore()
  expect(reopened.getSettings().workspaceCleanupPolicy?.inactive.afterDays).toBe(90)
  const patch = buildRuntimeClientSettingsPatch(
    reopened.getSettings(),
    SettingsUpdate.parse({
      workspaceCleanupPolicy: draft,
      expectedWorkspaceCleanupPolicy: changed
    }),
    process.platform
  )
  expect(Object.hasOwn(patch, 'expectedWorkspaceCleanupPolicy')).toBe(false)
  reopened.updateSettings(patch)
  expect(reopened.getSettings().workspaceCleanupPolicy?.inactive.afterDays).toBe(7)
  const legacy = { ...draft, inactive: { ...draft.inactive, afterDays: 21 } }
  reopened.updateSettings(
    buildRuntimeClientSettingsPatch(
      reopened.getSettings(),
      SettingsUpdate.parse({ workspaceCleanupPolicy: legacy }),
      process.platform
    )
  )
  expect(reopened.getSettings().workspaceCleanupPolicy?.inactive.afterDays).toBe(21)
})
