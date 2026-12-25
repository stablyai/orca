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

it('tells a sign-out that will be lost on quitting from one that is saved', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const file = join(root, 'orca-account-phones.json')
  const afterRestart = async (): Promise<string[]> => {
    const next = new AccountPhonesStore(root)
    await next.load()
    return next.toSignOut('ada')
  }
  mkdirSync(file)
  answer = async () => false
  expect(await phones.remove(phoneOf('ada'))).toEqual({ stillSignedIn: true, signOutUnsaved: true })
  expect(await afterRestart()).toEqual([])
  // The disk recovers while Orca is still asking.
  answer = async () => {
    rmSync(file, { recursive: true, force: true })
    return false
  }
  expect(await phones.remove(phoneOf('ada'))).toEqual({ stillSignedIn: true })
  expect(await afterRestart()).toEqual(['rtf_ada'])
  rmSync(file)
  mkdirSync(file)
  answer = async () => true
  expect(await phones.remove(phoneOf('ada'))).toEqual({})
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

it('owes nothing for a phone signed out by another ask during the last save', async () => {
  answer = async () => false
  const retrySave = store.retrySave.bind(store)
  let saves = 0
  vi.spyOn(store, 'retrySave').mockImplementation(async () => {
    saves += 1
    if (saves === 2) {
      await store.signedOut('rtf_ada')
    }
    return retrySave()
  })
  expect(await phones.remove(phoneOf('ada'))).toEqual({})
})

it('reports a phone for the email only as its own account, and never twice at once', async () => {
  await phones.letIn(phoneOf('bob'))
  expect(asked).toEqual([])
  await Promise.all([phones.letIn(phoneOf('ada')), phones.letIn(phoneOf('ada'))])
  expect(asked).toEqual(['rtf_ada'])
})
