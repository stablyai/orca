import { mkdtempSync, rmSync } from 'node:fs'
import { nativeTheme } from 'electron'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import * as active from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { handleSettingsSet } from './settings-set-handler'

vi.mock('electron', () => ({ nativeTheme: {} }))
vi.mock('./settings-update-side-effects', () => ({
  applySettingsUpdateSideEffects: async () => {}
}))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'cli-mode-'))
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})
const event = { sender: { id: 7 } }

it('rolls back the mode and legacy key together on durable write failure', async () => {
  const store = createStore()
  store.updateSettings({ checkAgentCliUpdates: false, agentCliAutoUpdateDefault: 'on' })
  await store.flushPendingOrThrowAsync()
  vi.spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains').mockImplementationOnce(
    () => {
      throw new Error('disk full')
    }
  )
  await expect(
    handleSettingsSet(store, undefined, event, { agentCliUpdateMode: 'auto' })
  ).rejects.toThrow('disk full')
  expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')
  expect(store.getSettings().checkAgentCliUpdates).toBe(false)
  expect(store.getSettings().agentCliUpdateMode).toBeUndefined()
})

it.each(['auto', 'off', 'remind', 'pending'] as const)(
  'rejects forged and combined CLI writes under %s',
  async (policy) => {
    const store = createStore()
    vi.spyOn(active, 'getActiveAgentCliPolicy').mockReturnValue(policy)
    const before = store.getSettings()
    for (const args of [
      { checkAgentCliUpdates: true },
      { agentCliUpdateMode: 'auto' as const },
      { agentCliUpdateMode: 'off' as const, checkAgentCliUpdates: true, theme: 'dark' as const }
    ]) {
      await expect(handleSettingsSet(store, undefined, event, args)).rejects.toThrow('managed')
    }
    expect(store.getSettings()).toBe(before)
  }
)

it('refuses a queued combined save without applying the theme or blocking later writes', async () => {
  const store = createStore()
  const previous = nativeTheme.themeSource
  const policy = vi
    .spyOn(active, 'getActiveAgentCliPolicy')
    .mockReturnValueOnce('member')
    .mockReturnValue('off')
  await expect(
    handleSettingsSet(
      store,
      undefined,
      event,
      { agentCliUpdateMode: 'auto', theme: 'dark' },
      undefined,
      {
        onThemeChanged: (theme) => {
          nativeTheme.themeSource = theme
        }
      }
    )
  ).rejects.toThrow('managed')
  expect(nativeTheme.themeSource).toBe(previous)
  policy.mockReturnValue('member')
  await handleSettingsSet(store, undefined, event, { agentCliUpdateMode: 'remind' })
  expect(store.getSettings().agentCliUpdateMode).toBe('remind')
})

it('leaves project Claude accounts to their own per-project handler', async () => {
  const store = createStore()
  store.updateSettings({ claudeAccountByProject: { 'repo-a': 'business' } })

  const write = await handleSettingsSet(store, undefined, event, { claudeAccountByProject: {} })

  expect(write.sanitizedArgs).toEqual({})
  expect(store.getSettings().claudeAccountByProject).toEqual({ 'repo-a': 'business' })
})
