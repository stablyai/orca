import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AntigravityAccountService } from './native-account-service'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

// Two saved accounts, `b` selected, and agy's keychain item rewritten since Orca last read it: a
// read of the login that names it could raise a keychain dialog.
async function drifted() {
  const h = harness(credential('a'))
  await h.service.addCurrentAccount()
  h.setNative(credential('b'))
  const { accounts } = await h.service.addCurrentAccount()
  await h.service.selectAccount(accounts.find((account) => account.subject === 'b')!.id)
  h.setNative(credential('a'))
  const backend = {
    ...h.backend,
    readWithoutPrompt: vi.fn(async () => ({
      fingerprint: 'rewritten',
      stableFrom: 0,
      settled: true
    }))
  }
  vi.mocked(h.backend.read).mockClear()
  const service = new AntigravityAccountService(h.store, backend, Date.now, {
    signInHoldsLogin: () => false,
    mayHaveDrifted: () => true
  })
  return { h, service }
}

it('never reads a login only a keychain dialog could name when nobody asked for the restore', async () => {
  const { h, service } = await drifted()
  await service.prepareForLaunch({ mayPrompt: false, quiet: true })
  expect(h.backend.read).not.toHaveBeenCalled()
  expect(h.getNative()).toBe(credential('a'))
})

it.skipIf(process.platform === 'win32')(
  'recovers a later private repair by row without changing the choice or restoring removed rows',
  async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-private-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const h = harness()
    const a = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('b', 2))
    const b = (await h.service.addCurrentAccount()).activeAccountId!
    const reopen = () =>
      new AntigravityAccountService(
        h.store,
        { ...h.backend, readForImport: h.backend.read },
        Date.now,
        undefined,
        () => true,
        dir
      )
    const repaired = refreshedWithoutIdToken(5, 'rotated', 'A@example.invalid')
    h.setNative(repaired)
    const service = reopen()
    await service.prepareProfile(a)
    await h.store.write({ ...h.getVault(), selectedAccountId: b, pendingManualSelection: a })
    await service.selectAccount(b)
    expect(h.getVault().pendingManualSelection).toBeUndefined()
    expect(h.getNative()).toBe(repaired)
    h.setNative(credential('a'))
    await h.service.readCurrentAccount()
    const saved = () => h.getVault().accounts.find((row) => row.id === a)?.credentials
    expect(saved()).toBe(credential('a'))
    const again = reopen()
    await again.prepareProfile(a)
    expect(saved()).toBe(repaired)
    expect((await again.readSelection()).selectedAccountId).toBe(b)
    await again.selectAccount(null)
    await again.removeAccount(a)
    await expect(reopen().prepareProfile(a)).rejects.toThrow('not found')
    expect(await h.service.readSelection()).toEqual({ selectedAccountId: null, accountIds: [b] })
  }
)
