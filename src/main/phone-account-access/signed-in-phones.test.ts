import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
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
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('asks only as the account a removed phone belongs to, and counts only its answer', async () => {
  expect(await phones.remove(phoneOf('bob'))).toBe(false)
  expect(asked).toEqual([])
  answer = async () => {
    account = 'bob'
    return true
  }
  expect(await phones.remove(phoneOf('ada'))).toBe(false)
  expect(asked).toEqual(['rtf_ada'])
  expect(store.toSignOut('ada')).toEqual(['rtf_ada'])
  answer = async () => true
  await phones.signOutRemoved()
  expect(asked).toEqual(['rtf_ada', 'rtf_bob'])
  expect(store.toSignOut('bob')).toEqual([])
  expect(phones.sessionIds()).toEqual(['rtf_bob', 'rtf_ada'])
})

it('reports a phone for the email only as its own account, and never twice at once', async () => {
  await phones.letIn(phoneOf('bob'))
  expect(asked).toEqual([])
  await Promise.all([phones.letIn(phoneOf('ada')), phones.letIn(phoneOf('ada'))])
  expect(asked).toEqual(['rtf_ada'])
})
