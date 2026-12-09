import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  readPersistedState,
  testState
} from '../../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../../persistence/profile-state/profile-state-sqlite-authority'
import { ProfileStateWriterError } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
import { watchMobilePushMode } from '../../push/mobile-push-delivery-policy'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn() })
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-push-settings-'))
  vi.stubEnv('ORCA_MOBILE_PUSH_MODE', '')
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

it.each(['known-failure', 'indeterminate'] as const)(
  'reconciles delivery after a %s write and retry',
  async (outcome) => {
    const store = createStore()
    await store.updateSettingsAndFlush({ mobilePushMode: 'full' })
    const controller = new RuntimeClientSettingsController(store)
    const apply = vi.fn()
    const observer = vi.fn()
    store.onSettingsChanged(observer)
    watchMobilePushMode(store, apply)
    apply.mockClear()
    const enabled = !store.getSettings().notifications.enabled
    const error = new ProfileStateWriterError('write-failed', 'failed to save settings', outcome)
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      throw error
    })
    await expect(
      controller.update({ mobilePushMode: 'redacted', hostNotifications: { enabled } })
    ).rejects.toBe(error)
    if (outcome === 'indeterminate') {
      expect(observer.mock.calls[0]?.[0]).toMatchObject({ notifications: { enabled } })
    }
    const retained = outcome === 'indeterminate' ? 'redacted' : 'full'
    expect(store.getSettings().mobilePushMode).toBe(retained)
    expect(apply).toHaveBeenLastCalledWith(retained)
    apply.mockClear()
    await controller.update({ mobilePushMode: 'redacted' })
    expect(apply).toHaveBeenCalledWith('redacted')
    expect(readPersistedState().settings.mobilePushMode).toBe('redacted')
  }
)

it('merges queued push updates with intervening host notification edits', async () => {
  const store = createStore()
  const controller = new RuntimeClientSettingsController(store)
  const enabled = !store.getSettings().notifications.enabled
  const terminalBell = !store.getSettings().notifications.terminalBell
  const queued = controller.update({
    mobilePushMode: 'disabled',
    hostNotifications: { terminalBell }
  })
  await controller.update({ hostNotifications: { enabled } })
  await queued
  expect(readPersistedState().settings).toMatchObject({
    mobilePushMode: 'disabled',
    notifications: { enabled, terminalBell }
  })
})

it('keeps the writer usable when preparing a patch fails before mutation', async () => {
  const store = createStore()
  const error = new Error('invalid patch')
  await expect(
    store.updateSettingsAndFlush(() => {
      throw error
    })
  ).rejects.toBe(error)
  await store.updateSettingsAndFlush({ mobilePushMode: 'redacted' })
  expect(readPersistedState().settings.mobilePushMode).toBe('redacted')
})
