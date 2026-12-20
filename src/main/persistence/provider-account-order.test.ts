import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ClaudeManagedAccount,
  CodexManagedAccount
} from '../../shared/agent-accounts/managed-account-types'
import {
  applyProviderAccountViewOrder,
  normalizeProviderAccountOrder
} from '../../shared/agent-accounts/provider-account-order'
import { SettingsUpdate } from '../../shared/rpc-contract/client-ui/client-settings-params'
import { buildRuntimeClientSettingsPatch } from '../runtime/client/settings/runtime-client-settings-shape'
import {
  AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS,
  automaticAccountSwitchAfter,
  hostAcceptsSettingWrite,
  projectHostOwnedSettings
} from '../../shared/settings/host-owned-settings'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

function account(id: string) {
  return { id, email: `${id}@example.com`, createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }
}

function claude(id: string): ClaudeManagedAccount {
  return { ...account(id), managedAuthPath: `/fixture/${id}`, authMethod: 'subscription-oauth' }
}

function codex(id: string): CodexManagedAccount {
  return { ...account(id), managedHomePath: `/fixture/${id}` }
}

describe('provider account order', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-provider-account-order-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('validates and independently clears early thresholds across restarts', async () => {
    writeDataFile({
      schemaVersion: 1,
      settings: { automaticAccountFiveHourPercent: '90', automaticAccountWeeklyPercent: 100 }
    })
    const store = createStore()
    const off = { automaticAccountFiveHourPercent: null, automaticAccountWeeklyPercent: null }
    expect(projectHostOwnedSettings(store.getSettings())).toMatchObject(off)
    expect(
      hostAcceptsSettingWrite({ automaticAccountSwitching: true }, 'automaticAccountWeeklyPercent')
    ).toBe(false)
    expect(SettingsUpdate.safeParse({ proactiveSwitchFloors: { claude: 7 } }).success).toBe(false)
    for (const value of [0, -1, 100, 2.1, '89', Infinity]) {
      expect(SettingsUpdate.safeParse({ automaticAccountFiveHourPercent: value }).success).toBe(
        false
      )
    }
    const thresholds = { automaticAccountFiveHourPercent: 91, automaticAccountWeeklyPercent: 73 }
    store.updateSettings({
      ...thresholds,
      automaticAccountSwitching: true,
      proactiveSwitchFloors: { claude: 123 }
    })
    store.updateSettings({ automaticAccountWeeklyPercent: 0 })
    await store.flushAsync()
    await closeTestStores()
    const reopened = createStore()
    expect(reopened.getSettings()).toMatchObject({
      ...thresholds,
      proactiveSwitchFloors: { claude: 123 }
    })
    reopened.updateSettings({ automaticAccountFiveHourPercent: null })
    expect(projectHostOwnedSettings(reopened.getSettings())).toMatchObject({
      automaticAccountFiveHourPercent: null,
      automaticAccountWeeklyPercent: 73
    })
    reopened.updateSettings({ automaticAccountWeeklyPercent: null })
    await reopened.flushAsync()
    await closeTestStores()
    expect(projectHostOwnedSettings(createStore().getSettings())).toMatchObject(off)
  })

  it('keeps the saved permutation through roster updates and reopen and rejects stale writes', async () => {
    const personal = claude('personal')
    const work = claude('work')
    const wsl = { ...claude('wsl'), managedAuthRuntime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const side = claude('side')
    const first = codex('first')
    const second = codex('second')
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [personal, wsl, work],
        codexManagedAccounts: [first, second],
        activeClaudeManagedAccountId: 'personal'
      }
    })
    const store = createStore()
    const original = store.getSettings()
    expect(
      normalizeProviderAccountOrder(
        original.claudeManagedAccounts,
        original.providerAccountOrder?.claude
      )
    ).toEqual([personal, wsl, work])

    const next = applyProviderAccountViewOrder(original.claudeManagedAccounts, undefined, [
      'work',
      'personal'
    ])
    store.updateSettings({
      providerAccountOrder: SettingsUpdate.parse({ providerAccountOrder: { claude: next } })
        .providerAccountOrder
    })
    store.updateSettings({
      providerAccountOrder: SettingsUpdate.parse({
        providerAccountOrder: { codex: ['second', 'first'] }
      }).providerAccountOrder
    })
    expect(store.getSettings().providerAccountOrder).toEqual({
      claude: ['work', 'wsl', 'personal'],
      codex: ['second', 'first']
    })
    store.updateSettings({ claudeManagedAccounts: [personal, wsl, side, work] })
    const afterSignIn = store.getSettings()
    expect(afterSignIn.providerAccountOrder?.claude).toEqual(['work', 'wsl', 'personal', 'side'])
    for (const ids of [
      ['work', 'wsl', 'personal'],
      ['work', 'wsl', 'personal', 'missing'],
      ['work', 'wsl', 'personal', 'personal']
    ]) {
      expect(() => store.updateSettings({ providerAccountOrder: { claude: ids } })).toThrow(
        'Accounts changed'
      )
      expect(store.getSettings()).toBe(afterSignIn)
    }

    store.updateSettings({ claudeManagedAccounts: [personal, side, work] })
    const beforeRepeat = store.getSettings()
    const noOp = { providerAccountOrder: { claude: ['work', 'personal', 'side'] } }
    expect(store.updateSettings(noOp, { notifyListeners: true })).toBe(beforeRepeat)
    const combined = store.updateSettings({ ...noOp, theme: 'light' }, { notifyListeners: true })
    expect(combined.theme).toBe('light')
    expect(combined.providerAccountOrder).toBe(beforeRepeat.providerAccountOrder)
    expect(store.updateSettings({ providerAccountOrder: undefined })).toBe(combined)
    expect(
      store.updateSettings({ providerAccountOrder: undefined, theme: 'dark' }).providerAccountOrder
    ).toBe(beforeRepeat.providerAccountOrder)
    await store.flushAsync()
    await closeTestStores()

    const reopened = createStore().getSettings()
    expect(projectHostOwnedSettings(reopened).providerAccountOrder).toEqual({
      claude: ['work', 'personal', 'side'],
      codex: ['second', 'first']
    })
    expect(reopened.activeClaudeManagedAccountId).toBe('personal')
    expect(
      projectHostOwnedSettings({
        ...reopened,
        providerAccountOrder: { ...reopened.providerAccountOrder, future: ['other'] }
      }).providerAccountOrder
    ).toEqual(reopened.providerAccountOrder)
    expect(SettingsUpdate.safeParse({ providerAccountOrder: { future: ['other'] } }).success).toBe(
      false
    )
  })

  it('preserves an older profile’s visible order when its roster first changes', () => {
    const personal = claude('personal')
    const work = { ...claude('work'), updatedAt: 2 }
    const side = { ...claude('side'), updatedAt: 3 }
    writeDataFile({
      schemaVersion: 1,
      settings: { claudeManagedAccounts: [personal, work] }
    })
    const store = createStore()
    store.updateSettings({ claudeManagedAccounts: [personal, work, side] })
    expect(store.getSettings().providerAccountOrder?.claude).toEqual(['work', 'personal', 'side'])
  })

  it('migrates retired experiment and legacy accept records on load without activating opted-out profiles', async () => {
    const personal = claude('personal')
    const work = claude('work')
    const persisted = { claude: ['work', 'personal'] }
    writeDataFile({
      schemaVersion: 1,
      settings: {
        experimentalAccountSwitching: false,
        automaticAccountSwitching: { acceptedAt: 123 },
        claudeManagedAccounts: [personal, work],
        providerAccountOrder: persisted
      }
    })
    const optedOut = createStore()
    expect('experimentalAccountSwitching' in optedOut.getSettings()).toBe(false)
    expect(optedOut.getSettings().automaticAccountSwitching).toBeUndefined()
    expect(projectHostOwnedSettings(optedOut.getSettings()).automaticAccountSwitching).toBe(false)
    expect(optedOut.getSettings().providerAccountOrder).toEqual(persisted)
    await closeTestStores()

    writeDataFile({
      schemaVersion: 1,
      settings: {
        experimentalAccountSwitching: true,
        automaticAccountSwitching: { acceptedAt: 456 },
        claudeManagedAccounts: [personal, work],
        providerAccountOrder: persisted
      }
    })
    const optedIn = createStore()
    expect('experimentalAccountSwitching' in optedIn.getSettings()).toBe(false)
    expect(optedIn.getSettings().automaticAccountSwitching).toBe(true)
    const projected = projectHostOwnedSettings(optedIn.getSettings())
    expect(projected.automaticAccountSwitching).toBe(true)
    expect(projected.experimentalAccountSwitching).toBe(true)
    expect(projected.hostSettingWrites).toContain('experimentalAccountSwitching')
    expect(SettingsUpdate.safeParse({ experimentalAccountSwitching: true }).success).toBe(false)
    expect(SettingsUpdate.parse({ automaticAccountSwitching: null })).toEqual({
      automaticAccountSwitching: false
    })
    const reorder = SettingsUpdate.parse({ providerAccountOrder: { claude: ['personal', 'work'] } })
    optedIn.updateSettings({ providerAccountOrder: reorder.providerAccountOrder })
    expect(optedIn.getSettings().providerAccountOrder).toEqual({ claude: ['personal', 'work'] })
    const legacyOptOut = SettingsUpdate.parse({ experimentalAccountSwitching: false })
    optedIn.updateSettings(
      buildRuntimeClientSettingsPatch(optedIn.getSettings(), legacyOptOut, process.platform)
    )
    expect('experimentalAccountSwitching' in optedIn.getSettings()).toBe(false)
    expect(optedIn.getSettings().automaticAccountSwitching).toBe(false)
    expect(optedIn.getSettings().automaticAccountSwitchHistory).toBeUndefined()
    const afterOptOut = projectHostOwnedSettings(optedIn.getSettings())
    expect(afterOptOut.experimentalAccountSwitching).toBe(false)
    expect(afterOptOut.hostSettingWrites).not.toContain('experimentalAccountSwitching')
  })

  it('turning automatic switching off dismisses the quota stops up to then, also once it is back on', () => {
    writeDataFile({ schemaVersion: 1, settings: { automaticAccountSwitching: true } })
    const store = createStore()
    const floors = () =>
      AUTOMATIC_ACCOUNT_SWITCH_PROVIDERS.map((provider) =>
        automaticAccountSwitchAfter(store.getSettings(), provider)
      )
    expect(floors()).toEqual([0, 0, 0, 0, 0])
    const clock = vi.spyOn(Date, 'now').mockReturnValue(5_000)
    try {
      store.updateSettings({ automaticAccountSwitching: false })
      clock.mockReturnValue(9_000)
      store.updateSettings({ automaticAccountSwitching: true })
      store.updateSettings({ automaticAccountSwitching: true })
    } finally {
      clock.mockRestore()
    }
    expect(floors()).toEqual([5_000, 5_000, 5_000, 5_000, 5_000])
  })

  it('returns exactly the current accounts and appends missing IDs in roster order', () => {
    const roster = [account('a'), account('b'), account('c'), account('d')]
    const result = normalizeProviderAccountOrder(roster, ['d', 'unknown', 'b', 'd'])
    expect(result.map(({ id }) => id)).toEqual(['d', 'b', 'a', 'c'])
    expect(
      normalizeProviderAccountOrder(
        roster,
        result.map(({ id }) => id)
      )
    ).toEqual(result)
  })

  it('persists pausedAccounts per provider across reopen, preserves them on manual select, and rejects unknown providers', async () => {
    const personal = claude('personal')
    const work = claude('work')
    const first = codex('first')
    writeDataFile({
      schemaVersion: 1,
      settings: {
        claudeManagedAccounts: [personal, work],
        codexManagedAccounts: [first],
        activeClaudeManagedAccountId: 'personal'
      }
    })
    const store = createStore()
    store.updateSettings({
      pausedAccounts: SettingsUpdate.parse({ pausedAccounts: { claude: ['work', 'work', ''] } })
        .pausedAccounts
    })
    store.updateSettings({
      pausedAccounts: SettingsUpdate.parse({ pausedAccounts: { codex: ['first'] } }).pausedAccounts
    })
    expect(store.getSettings().pausedAccounts).toEqual({
      claude: ['work'],
      codex: ['first']
    })

    // Manual selection of a paused account succeeds and does not resume it.
    store.updateSettings({ activeClaudeManagedAccountId: 'work' })
    expect(store.getSettings().activeClaudeManagedAccountId).toBe('work')
    expect(store.getSettings().pausedAccounts).toEqual({
      claude: ['work'],
      codex: ['first']
    })

    // No-op and undefined writes preserve the existing reference.
    const beforeNoop = store.getSettings()
    expect(store.updateSettings({ pausedAccounts: { claude: ['work'] } })).toBe(beforeNoop)
    expect(store.updateSettings({ pausedAccounts: undefined })).toBe(beforeNoop)

    await store.flushAsync()
    await closeTestStores()

    const reopened = createStore()
    const projected = projectHostOwnedSettings(reopened.getSettings())
    expect(projected.pausedAccounts).toEqual({ claude: ['work'], codex: ['first'] })
    expect(projected.hostSettingWrites).toContain('pausedAccounts')
    expect(SettingsUpdate.safeParse({ pausedAccounts: { future: ['x'] } }).success).toBe(false)

    // Resuming claude clears only claude and keeps codex.
    reopened.updateSettings({ pausedAccounts: { claude: [] } })
    expect(reopened.getSettings().pausedAccounts).toEqual({ codex: ['first'] })

    // Repeated pause-and-delete cycles prune deleted IDs while preserving live paused accounts.
    for (let i = 0; i < 100; i += 1) {
      const temp = claude(`temp-${i}`)
      reopened.updateSettings({ claudeManagedAccounts: [personal, work, temp] })
      reopened.updateSettings({ pausedAccounts: { claude: ['work', temp.id] } })
      reopened.updateSettings({ claudeManagedAccounts: [personal, work] })
    }
    expect(reopened.getSettings().pausedAccounts).toEqual({ claude: ['work'], codex: ['first'] })
  })
})
