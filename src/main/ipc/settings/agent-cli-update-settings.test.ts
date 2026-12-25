import { mkdtempSync, rmSync } from 'node:fs'
import { nativeTheme } from 'electron'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import * as active from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { answerAgentCliAutoUpdateCard } from '../../agent-cli-update/agent-cli-consent'
import { publishSystemResume } from '../../power/system-power-lifecycle'
import { followAgentCliAutoUpdateDefault } from './agent-cli-auto-update'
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

it('persists both representations without accepting a renderer prompt claim', async () => {
  const store = createStore()
  const write = await handleSettingsSet(store, undefined, event, {
    agentCliUpdateMode: 'auto',
    agentCliAutoUpdatePromptSeen: true,
    agentCliAutoUpdateDefault: 'on'
  })
  expect(write.sanitizedArgs).toEqual({ agentCliUpdateMode: 'auto', checkAgentCliUpdates: true })
  await closeTestStores()
  const reopened = createStore()
  expect(reopened.getSettings().agentCliUpdateMode).toBe('auto')
  expect(reopened.getSettings().agentCliAutoUpdatePromptSeen).toBeUndefined()
  await handleSettingsSet(reopened, undefined, event, { checkAgentCliUpdates: false })
  expect(reopened.getSettings()).toMatchObject({
    agentCliUpdateMode: 'off',
    checkAgentCliUpdates: false
  })
  await handleSettingsSet(reopened, undefined, event, { checkAgentCliUpdates: true })
  expect(reopened.getSettings().agentCliUpdateMode).toBe('remind')
})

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

it('keeps a newer theme when an older combined save finishes', async () => {
  const store = createStore()
  const themeEffects = {
    onThemeChanged: (theme: typeof nativeTheme.themeSource) => {
      nativeTheme.themeSource = theme
    }
  }
  vi.spyOn(store, 'updateSettingsAndFlush').mockImplementationOnce(async (updates) => {
    const saved = store.updateSettings(updates)
    await handleSettingsSet(store, undefined, event, { theme: 'light' }, undefined, themeEffects)
    return saved
  })
  await handleSettingsSet(
    store,
    undefined,
    event,
    { agentCliUpdateMode: 'remind', theme: 'dark' },
    undefined,
    themeEffects
  )
  expect(nativeTheme.themeSource).toBe('light')
})

it('keeps announcement dismissal distinct from choosing Auto across restarts', async () => {
  const store = createStore()
  store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
  expect(await answerAgentCliAutoUpdateCard(store, 'auto')).toEqual({ saved: true })
  await closeTestStores()
  const reopened = createStore()
  expect(reopened.getSettings()).toMatchObject({
    agentCliUpdateMode: 'auto',
    agentCliAutoUpdateDefault: 'on'
  })
  await handleSettingsSet(reopened, undefined, event, { agentCliUpdateMode: 'auto' })
  expect(reopened.getSettings().agentCliAutoUpdateDefault).toBe('on')
  await handleSettingsSet(reopened, undefined, event, { agentCliUpdateMode: 'remind' })
  await handleSettingsSet(reopened, undefined, event, { agentCliUpdateMode: 'auto' })
  await closeTestStores()
  const saved = createStore().getSettings()
  expect(saved.agentCliUpdateMode).toBe('auto')
  expect(saved.agentCliAutoUpdateDefault).toBeUndefined()
})

it('never lets a stale card replace a choice made elsewhere', async () => {
  const store = createStore()
  store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
  await handleSettingsSet(store, undefined, event, { agentCliUpdateMode: 'off' })
  expect(await answerAgentCliAutoUpdateCard(store, 'auto')).toEqual({ saved: false })
  expect(store.getSettings()).toMatchObject({
    agentCliUpdateMode: 'off',
    checkAgentCliUpdates: false
  })
})

it('yields to an opt-out that lands while the card is saving', async () => {
  const store = createStore()
  store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
  const flush = store.updateSettingsAndFlush.bind(store)
  vi.spyOn(store, 'updateSettingsAndFlush').mockImplementationOnce((updates, options) => {
    store.updateSettings({ checkAgentCliUpdates: false })
    return flush(updates, options)
  })
  expect(await answerAgentCliAutoUpdateCard(store, 'auto')).toEqual({ saved: false })
  expect(store.getSettings().checkAgentCliUpdates).toBe(false)
  expect(store.getSettings().agentCliUpdateMode).toBeUndefined()
})

it('keeps a card opt-out through restarts and later versions', async () => {
  const store = createStore()
  store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
  expect(await answerAgentCliAutoUpdateCard(store, 'remind')).toEqual({ saved: true })
  await closeTestStores()
  const reopened = createStore()
  followAgentCliAutoUpdateDefault(reopened, '9.0.0').dispose()
  expect(reopened.getSettings().agentCliUpdateMode).toBe('remind')
  expect(await answerAgentCliAutoUpdateCard(reopened, 'auto')).toEqual({ saved: false })
})

it('reports a failed card save instead of closing', async () => {
  const store = createStore()
  store.updateSettings({ agentCliAutoUpdateDefault: 'on' })
  await store.flushPendingOrThrowAsync()
  vi.spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains').mockImplementationOnce(
    () => {
      throw new Error('disk full')
    }
  )
  await expect(answerAgentCliAutoUpdateCard(store, 'remind')).rejects.toThrow('disk full')
  expect(store.getSettings().agentCliUpdateMode).toBeUndefined()
})

it('turns on at 24 hours in an open app, once, and not before onboarding closes', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: 1_800_000_000_000 })
  const store = createStore()
  store.updateOnboarding({ closedAt: null })
  const changes = vi.fn()
  const stop = store.onSettingsChanged(changes)
  const byDefault = followAgentCliAutoUpdateDefault(store, '1.0.0')
  try {
    vi.advanceTimersByTime(86_400_000)
    expect(store.getSettings().agentCliAutoUpdateDefault).not.toBe('on')
    store.updateOnboarding({ closedAt: Date.now() })
    byDefault.settle()
    expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')
    changes.mockClear()
    publishSystemResume()
    vi.advanceTimersByTime(86_400_000)
    expect(changes).not.toHaveBeenCalled()
  } finally {
    stop()
    byDefault.dispose()
  }
})

it('waits again when the timer fires early, and catches up after sleep', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: 1_800_000_000_000 })
  const store = createStore()
  store.updateSettings({
    agentCliAutoUpdateDefault: { installedVersion: '1.0.0', startsAt: Date.now() + 3_600_000 }
  })
  store.updateOnboarding({ closedAt: Date.now() })
  const byDefault = followAgentCliAutoUpdateDefault(store, '1.0.0')
  try {
    vi.setSystemTime(Date.now() - 1_800_000)
    vi.advanceTimersByTime(3_600_000)
    expect(store.getSettings().agentCliAutoUpdateDefault).not.toBe('on')
    vi.setSystemTime(Date.now() + 1_800_000)
    publishSystemResume()
    expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')
  } finally {
    byDefault.dispose()
  }
})

it('does not spin when a corrected clock leaves the deadline a month away', () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: 1_800_000_000_000 })
  const store = createStore()
  store.updateOnboarding({ closedAt: null })
  followAgentCliAutoUpdateDefault(store, '1.0.0').dispose()
  vi.setSystemTime(Date.now() - 30 * 86_400_000)
  const reads = vi.spyOn(store, 'getOnboarding')
  const byDefault = followAgentCliAutoUpdateDefault(store, '1.0.0')
  try {
    vi.advanceTimersByTime(60_000)
    expect(reads).toHaveBeenCalledTimes(1)
    store.updateOnboarding({ closedAt: Date.now() })
    byDefault.settle()
    vi.advanceTimersByTime(86_400_000)
    expect(store.getSettings().agentCliAutoUpdateDefault).toBe('on')
  } finally {
    byDefault.dispose()
  }
})
