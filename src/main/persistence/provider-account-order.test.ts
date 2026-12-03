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
import { projectHostOwnedSettings } from '../../shared/settings/host-owned-settings'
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
        experimentalAccountSwitching: true,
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
      settings: { experimentalAccountSwitching: true, claudeManagedAccounts: [personal, work] }
    })
    const store = createStore()
    store.updateSettings({ claudeManagedAccounts: [personal, work, side] })
    expect(store.getSettings().providerAccountOrder?.claude).toEqual(['work', 'personal', 'side'])
  })

  it('rejects the reorder RPC payload and preserves saved order while the experiment is off', () => {
    const personal = claude('personal')
    const work = claude('work')
    const persisted = { claude: ['work', 'personal'] }
    writeDataFile({
      schemaVersion: 1,
      settings: { claudeManagedAccounts: [personal, work], providerAccountOrder: persisted }
    })
    const store = createStore()
    const reorder = SettingsUpdate.parse({ providerAccountOrder: { claude: ['personal', 'work'] } })
    expect(projectHostOwnedSettings(store.getSettings()).experimentalAccountSwitching).toBe(false)
    expect(() =>
      store.updateSettings({ providerAccountOrder: reorder.providerAccountOrder })
    ).toThrow('Account switching experiment is disabled')
    store.updateSettings({ claudeManagedAccounts: [personal, work, claude('side')] })
    expect(store.getSettings().providerAccountOrder).toEqual(persisted)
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
})
