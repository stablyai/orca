import { expect, it } from 'vitest'
import { readAgySwitchBackups } from './agy-quota-group'
import type { StoredAntigravityAccount } from './native-account-store'
import { parseAntigravityNativeCredential } from './native-credential-codec'
import { credential } from './native-account-test-fixtures'

const account = (
  id: string,
  generation: number,
  signedOutAt?: number
): StoredAntigravityAccount => ({
  id,
  email: `${id}@example.invalid`,
  subject: id,
  authMethod: 'consumer',
  createdAt: 1,
  updatedAt: 100,
  credentials: credential(id, generation),
  ...(signedOutAt === undefined ? {} : { signedOutAt })
})

it('skips a saved account usage found signed out until a newer credential is saved', () => {
  const backups = (b: StoredAntigravityAccount) =>
    readAgySwitchBackups(
      { accounts: [account('a', 1), b, account('c', 3)], selectedAccountId: 'a' },
      parseAntigravityNativeCredential,
      new Set(),
      200
    )?.backups.map((entry) => entry.account.id)

  expect(backups(account('b', 2))).toEqual(['b', 'c'])
  expect(backups(account('b', 2, 150))).toEqual(['c'])
  expect(backups({ ...account('b', 2, 150), updatedAt: 160 })).toEqual(['b', 'c'])
})
