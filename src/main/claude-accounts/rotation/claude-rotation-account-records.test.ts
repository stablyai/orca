import { expect, it } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { rotationAccountRecords } from './claude-rotation-account-records'

function account(id: string): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.test`,
    managedAuthPath: `/accounts/${id}`,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

it('writes the records again after a save whose outcome was unknown', async () => {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    claudeManagedAccounts: [account('a'), account('b')],
    managedAccountDisplayNames: { claude: { a: 'Work' } }
  }
  let disk = settings
  let fail = true
  const flushed: Partial<GlobalSettings>[] = []
  const records = rotationAccountRecords({
    getSettings: () => settings,
    updateSettingsAndFlush: async (patch) => {
      flushed.push(patch)
      // An unknown outcome is not rolled back: memory keeps the change, disk may not have it.
      settings = { ...settings, ...patch }
      if (fail) {
        throw new Error('write outcome unknown')
      }
      disk = settings
      return settings
    }
  })
  // Nothing has failed yet, so the records as they stand are the ones on disk.
  expect(await records.save()).toBe(true)
  expect(flushed).toHaveLength(0)
  expect(await records.exchange('a', 'b')).toBe(false)
  expect(disk.claudeManagedAccounts[0]?.email).toBe('a@example.test')
  expect(await records.save()).toBe(false)
  fail = false
  expect(await records.save()).toBe(true)
  expect(disk.claudeManagedAccounts.map((record) => record.email)).toEqual([
    'b@example.test',
    'a@example.test'
  ])
  expect(disk.managedAccountDisplayNames?.claude).toEqual({ b: 'Work' })
  // Once a write succeeds there is nothing left to write.
  expect(await records.save()).toBe(true)
  expect(flushed).toHaveLength(3)
})
