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
})
