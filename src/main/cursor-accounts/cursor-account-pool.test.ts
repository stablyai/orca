import { beforeEach, expect, it } from 'vitest'
import { createCursorAccountPool, type CursorAccountPoolDeps } from './cursor-account-pool'
import { cursorLoginSubject, type CursorLoginSnapshot } from './cursor-credential'
import type { CursorStoredVault } from './cursor-account-vault'
import type { CursorUsageInput } from '../../shared/cursor-accounts/cursor-consumption'
import { resetCursorLoginSelectionForTests } from './cursor-login-selection'
import { noteCursorSessionLogin, resetCursorSessionLoginsForTests } from './cursor-session-login'

function token(subject: string): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ sub: subject, exp: 4_000_000_000 })).toString(
    'base64url'
  )
  return `${header}.${payload}.sig`
}

function login(subject: string, email: string): CursorLoginSnapshot {
  return { accessToken: token(subject), refreshToken: null, apiKey: null, authInfo: { email } }
}

function account(subject: string, email: string) {
  return {
    id: subject,
    email,
    displayName: null,
    session: login(subject, email),
    quotaHeld: false
  }
}

const remaining: CursorUsageInput = {
  status: 'ok',
  buckets: [
    { name: 'Cursor Models', usedPercent: 90 },
    { name: 'Other Models', usedPercent: 100 }
  ],
  monthly: { usedPercent: 92 }
}

const exhausted: CursorUsageInput = {
  status: 'ok',
  buckets: [
    { name: 'Cursor Models', usedPercent: 100 },
    { name: 'Other Models', usedPercent: 100 }
  ],
  monthly: { usedPercent: 100 }
}

function harness(options: {
  accounts: ReturnType<typeof account>[]
  usage?: Map<string, CursorUsageInput>
  loginAs?: CursorLoginSnapshot
  failLogin?: boolean
  unreadable?: boolean
  failUsage?: Set<string>
}) {
  let vault: CursorStoredVault = { version: 1, accounts: options.accounts }
  let current: CursorLoginSnapshot | null = options.accounts[0]?.session ?? null
  let writes = 0
  const usage = options.usage ?? new Map<string, CursorUsageInput>()
  const deps: CursorAccountPoolDeps = {
    supported: true,
    readVault: async () => {
      if (options.unreadable) {
        throw new Error('Saved Cursor accounts could not be read.')
      }
      return vault
    },
    writeVault: async (next) => {
      writes += 1
      vault = next
    },
    readLogin: async () => current,
    writeLogin: async (snapshot, expected) => {
      if ((current?.accessToken ?? null) !== expected) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      current = snapshot
    },
    clearLogin: async (expected) => {
      if ((current?.accessToken ?? null) !== expected) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      current = null
    },
    fetchUsage: async (session) => {
      const id = cursorLoginSubject(session.accessToken)
      if (options.failUsage?.has(id)) {
        throw new Error('offline')
      }
      return usage.get(id) ?? remaining
    },
    login: async () => {
      if (options.failLogin) {
        throw new Error('Cursor sign-in did not finish.')
      }
      if (options.loginAs) {
        current = options.loginAs
      }
    }
  }
  return {
    pool: createCursorAccountPool(deps),
    vault: () => vault,
    token: () => current?.accessToken ?? null,
    subject: () => (current ? cursorLoginSubject(current.accessToken) : null),
    writes: () => writes
  }
}

beforeEach(() => {
  resetCursorLoginSelectionForTests()
  resetCursorSessionLoginsForTests()
})

it('installs the next account when the first included allowance is gone', async () => {
  const usage = new Map<string, CursorUsageInput>([
    ['user-a', exhausted],
    ['user-b', remaining]
  ])
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage
  })
  const state = await rig.pool.list()
  expect(state.consumingId).toBe('user-b')
  expect(rig.subject()).toBe('user-b')
  expect(state.accounts.map((item) => item.id)).toEqual(['user-a', 'user-b'])
})

it('keeps a 90/100/92 account in use and follows a new list order', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')]
  })
  expect((await rig.pool.list()).consumingId).toBe('user-a')
  expect(rig.subject()).toBe('user-a')
  const reordered = await rig.pool.reorder(['user-b', 'user-a'])
  expect(reordered.accounts.map((item) => item.id)).toEqual(['user-b', 'user-a'])
  expect(reordered.consumingId).toBe('user-b')
  expect(rig.subject()).toBe('user-b')
})

it('retries one quota failure, then a second failure only moves to the account after that', async () => {
  const rig = harness({
    accounts: [
      account('user-a', 'a@example.com'),
      account('user-b', 'b@example.com'),
      account('user-c', 'c@example.com')
    ]
  })
  noteCursorSessionLogin('chat-1', 'user-a')
  const first = await rig.pool.onQuotaFailure('chat-1')
  expect(first).toEqual({ retry: true, nextId: 'user-b' })
  expect(rig.subject()).toBe('user-b')
  const second = await rig.pool.onQuotaFailure('chat-1')
  expect(second).toEqual({ retry: false, nextId: 'user-c' })
  expect(rig.subject()).toBe('user-c')
})

it('logout keeps the card and remove drops it', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')]
  })
  const loggedOut = await rig.pool.logout('user-a')
  expect(loggedOut.accounts.map((item) => [item.id, item.hasSession])).toEqual([
    ['user-a', false],
    ['user-b', true]
  ])
  expect(rig.subject()).toBe('user-b')
  const removed = await rig.pool.remove('user-b')
  expect(removed.accounts.map((item) => item.id)).toEqual(['user-a'])
  expect(rig.subject()).toBe(null)
})

it('keeps saved accounts when sign-in does not finish', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    failLogin: true
  })
  const state = await rig.pool.add()
  expect(state.error).toBe('Cursor sign-in did not finish.')
  expect(state.accounts.map((item) => item.email)).toEqual(['a@example.com', 'b@example.com'])
  expect(rig.subject()).toBe('user-a')
})

it('adds a login without dropping the accounts already saved', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    loginAs: login('user-b', 'b@example.com')
  })
  const state = await rig.pool.add()
  expect(state.accounts.map((item) => item.email)).toEqual(['a@example.com', 'b@example.com'])
  expect(rig.vault().accounts[0]?.session?.accessToken).toBe(token('user-a'))
  expect(rig.subject()).toBe('user-a')
})

it('does not log out an account that is not the one in use', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')]
  })
  await rig.pool.list()
  const state = await rig.pool.logout('user-b')
  expect(state.accounts.every((item) => item.hasSession)).toBe(true)
  expect(rig.subject()).toBe('user-a')
})

it('keeps the current login when its usage cannot be read', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map([['user-a', { status: 'error', error: 'offline' }]])
  })
  expect((await rig.pool.list()).consumingId).toBe('user-a')
  expect(rig.subject()).toBe('user-a')
})

it('clears a held quota failure after a later reading shows allowance left', async () => {
  const held = account('user-a', 'a@example.com')
  held.quotaHeld = true
  const rig = harness({
    accounts: [held, account('user-b', 'b@example.com')]
  })
  expect((await rig.pool.list()).consumingId).toBe('user-a')
  expect(rig.vault().accounts[0]?.quotaHeld).toBe(false)
})

it('does not replace a vault it cannot read', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    unreadable: true
  })
  const state = await rig.pool.list()
  expect(state.error).toBe('Saved Cursor accounts could not be read.')
  expect(state.accounts).toEqual([])
  expect(rig.writes()).toBe(0)
})

it('does not rotate a shared pool when a call reports no included allowance', async () => {
  const shared: CursorUsageInput = { ...exhausted, sharedPool: true }
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map([
      ['user-a', shared],
      ['user-b', shared]
    ])
  })
  expect((await rig.pool.list()).consumingId).toBe('user-a')
  noteCursorSessionLogin('chat-1', 'user-a')
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: false, nextId: 'user-a' })
  expect(rig.subject()).toBe('user-a')
})

it('charges the login the chat launched under, not the login installed for new calls', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')]
  })
  await rig.pool.list()
  noteCursorSessionLogin('chat-1', 'user-b')
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: true, nextId: 'user-a' })
  expect(rig.vault().accounts.find((item) => item.id === 'user-b')?.quotaHeld).toBe(true)
  expect(rig.vault().accounts.find((item) => item.id === 'user-a')?.quotaHeld).toBe(false)
  expect(rig.subject()).toBe('user-a')
})

it('keeps the current login when every saved session has no included allowance', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', exhausted],
      ['user-b', exhausted]
    ])
  })
  const state = await rig.pool.list()
  expect(state.consumingId).toBe('user-a')
  expect(rig.subject()).toBe('user-a')
})

it('skips an exhausted personal login and does not rotate a later shared pool', async () => {
  const shared: CursorUsageInput = { ...exhausted, sharedPool: true }
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', exhausted],
      ['user-b', shared]
    ])
  })
  expect((await rig.pool.list()).consumingId).toBe('user-b')
  expect(rig.subject()).toBe('user-b')
  noteCursorSessionLogin('chat-1', 'user-b')
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: false, nextId: 'user-b' })
  expect(rig.subject()).toBe('user-b')
})

it('keeps a known shared pool when a later usage read fails', async () => {
  const shared: CursorUsageInput = { ...remaining, sharedPool: true }
  const failUsage = new Set<string>()
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', shared],
      ['user-b', remaining]
    ]),
    failUsage
  })
  expect((await rig.pool.list()).sharedPool).toBe(true)
  failUsage.add('user-a')
  expect((await rig.pool.refresh('user-a')).sharedPool).toBe(true)
  noteCursorSessionLogin('chat-1', 'user-a')
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: false, nextId: 'user-a' })
  expect(rig.subject()).toBe('user-a')
})
