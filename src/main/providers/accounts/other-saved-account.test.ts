import { expect, it } from 'vitest'
import { createOtherSavedAccountCheck } from './other-saved-account'
import { otherHostAccountsSkipReason } from './automatic-switch-reason'

const host = (id: string) => ({
  id,
  managedHomeRuntime: 'host' as const,
  managedHomePath: `/h/${id}`
})

it('never offers a paused account as the switch destination, and still switches away from a paused active one', () => {
  const check = createOtherSavedAccountCheck('codex')
  const settings = (active: string, paused: string[], ids = ['a', 'b', 'c']) => ({
    activeCodexManagedAccountId: active,
    codexManagedAccounts: ids.map(host),
    pausedAccounts: { codex: paused }
  })
  // Only remaining other account is paused: no destination, normal all-paused stop.
  expect(check(settings('a', ['b'], ['a', 'b']))).toBe(false)
  expect(otherHostAccountsSkipReason(['a', 'b'].map(host), 'a', new Set(['b']))).toBe('all-paused')
  expect(check(settings('a', ['b', 'c']))).toBe(false)
  expect(check(settings('a', ['b']))).toBe(true)
  expect(check(settings('a', ['a']))).toBe(true)
  // A WSL-lane account is never a host destination.
  expect(
    check({
      activeCodexManagedAccountId: 'a',
      codexManagedAccounts: [host('a'), { ...host('w'), managedHomeRuntime: 'wsl' as const }],
      pausedAccounts: {}
    })
  ).toBe(false)
})
