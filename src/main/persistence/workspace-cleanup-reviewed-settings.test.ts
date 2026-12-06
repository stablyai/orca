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
