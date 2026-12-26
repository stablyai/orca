import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountPhonesStore } from './account-phones-store'

let root = ''
let path = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-account-phones-'))
  path = join(root, 'orca-account-phones.json')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const savedIds = async (): Promise<string[]> => {
  const store = new AccountPhonesStore(root)
  await store.load()
  return store.removedSessionIds()
}

it('saves a removed phone once the disk takes it again', async () => {
  mkdirSync(path)
  const store = new AccountPhonesStore(root)
  await store.remove({ accountId: 'ada', sessionId: 'rtf_phone' })
  expect(store.removedSessionIds()).toEqual(['rtf_phone'])
  rmSync(path, { recursive: true })
  store.retrySave()
  await vi.waitFor(async () => expect(await savedIds()).toEqual(['rtf_phone']))
})

// Windows has no file mode that stops its owner reading, and root reads anything.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'never writes over a file it could not read',
  async () => {
    const earlier = JSON.stringify({
      removed: [{ accountId: 'ada', sessionId: 'rtf_first', signedOut: false }],
      announced: [],
      emailed: []
    })
    writeFileSync(path, earlier)
    chmodSync(path, 0o000)
    const store = new AccountPhonesStore(root)
    await store.remove({ accountId: 'ada', sessionId: 'rtf_second' })
    chmodSync(path, 0o600)
    expect(readFileSync(path, 'utf8')).toBe(earlier)
    store.retrySave()
    await vi.waitFor(async () => expect(await savedIds()).toEqual(['rtf_first', 'rtf_second']))
  }
)
