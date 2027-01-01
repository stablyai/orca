import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountPhonesStore } from './account-phones-store'
import { SignedInPhones } from './signed-in-phones'

const phoneOf = (accountId: string) => ({ accountId, sessionId: `rtf_${accountId}`, phoneKey: 'k' })
let root = ''
let store: AccountPhonesStore
let account: string | null
let asked: string[]
let answer: () => Promise<boolean>
let phones: SignedInPhones

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-signed-in-phones-'))
  store = new AccountPhonesStore(root)
  account = 'ada'
  asked = []
  answer = async () => true
  const ask = (sessionId: string): Promise<boolean> => {
    asked.push(sessionId)
    return answer()
  }
  phones = new SignedInPhones({
    store,
    signedInAccount: () => account,
    signOutPhone: ask,
    reportOpened: ask,
    endPhones: () => {},
    forgetPhones: () => {}
  })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

it('asks only as the account a removed phone belongs to, and counts only its answer', async () => {
  expect(await phones.remove(phoneOf('bob'))).toEqual({ stillSignedIn: true })
  expect(asked).toEqual([])
  answer = async () => {
    account = 'bob'
    return true
  }
  expect(await phones.remove(phoneOf('ada'))).toEqual({ stillSignedIn: true })
  expect(asked).toEqual(['rtf_ada'])
  expect(store.toSignOut('ada')).toEqual(['rtf_ada'])
  answer = async () => true
  await phones.signOutRemoved()
  expect(asked).toEqual(['rtf_ada', 'rtf_bob'])
  expect(store.toSignOut('bob')).toEqual([])
  expect(phones.sessionIds()).toEqual(['rtf_bob', 'rtf_ada'])
})

it('keeps a saved sign-out counted as saved when a later write fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const file = join(root, 'orca-account-phones.json')
  answer = async () => {
    renameSync(file, `${file}.kept`)
    mkdirSync(file)
    store.noteTold('emailed', 'rtf_bob')
    return false
  }
  expect(await phones.remove(phoneOf('ada'))).toEqual({ stillSignedIn: true })
  rmSync(file, { recursive: true })
  renameSync(`${file}.kept`, file)
  const next = new AccountPhonesStore(root)
  await next.load()
  expect(next.toSignOut('ada')).toEqual(['rtf_ada'])
})
