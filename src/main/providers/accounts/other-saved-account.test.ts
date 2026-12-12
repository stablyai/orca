import { expect, it } from 'vitest'
import { createOtherSavedAccountCheck } from './other-saved-account'

const account = (id: string) => ({ id })

it('scans a settings object once and answers anew when settings are replaced', () => {
  const check = createOtherSavedAccountCheck('codex')
  let reads = 0
  const roster = [account('a')]
  const one = {
    activeCodexManagedAccountId: 'a',
    get codexManagedAccounts() {
      reads += 1
      return roster
    }
  }
  expect(check(one)).toBe(false)
  expect(check(one)).toBe(false)
  expect(reads).toBe(1)
  const two = { ...one, codexManagedAccounts: [account('a'), account('b')] }
  expect(check(two)).toBe(true)
})
