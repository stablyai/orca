import { beforeEach, expect, it } from 'vitest'
import { createCursorAccountPool, type CursorAccountPoolDeps } from './cursor-account-pool'
import { cursorLoginSubject, type CursorLoginSnapshot } from './cursor-credential'
import type { CursorStoredVault } from './cursor-account-vault'
import type { CursorUsageInput } from '../../shared/cursor-accounts/cursor-consumption'
import {
  armCursorLoginSpawnHoldForTests,
  releaseCursorLoginAcrossSpawn,
  resetCursorLoginSelectionForTests
} from './cursor-login-selection'
import {
  cursorSessionLogin,
  noteCursorSessionLogin,
  resetCursorSessionLoginsForTests
} from './cursor-session-login'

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
  errorUsage?: Set<string>
  failWrite?: () => boolean
  failCredential?: boolean
  now?: () => number
  onLogin?: () => void
  waitForLogin?: () => Promise<void>
  pauseUsage?: () => Promise<void>
}) {
  let vault: CursorStoredVault = { version: 1, accounts: options.accounts }
  let current: CursorLoginSnapshot | null = options.accounts[0]?.session ?? null
  let writes = 0
  let loginWrites = 0
  const usage = options.usage ?? new Map<string, CursorUsageInput>()
  const deps: CursorAccountPoolDeps = {
    supported: true,
    readVault: async () => {
      if (options.unreadable) {
        throw new Error('Saved Cursor accounts could not be read.')
      }
      return structuredClone(vault)
    },
    now: options.now,
    writeVault: async (next) => {
      if (options.failWrite?.()) {
        throw new Error('Could not update the Cursor accounts.')
      }
      writes += 1
      vault = next
    },
    readLogin: async () => current,
    writeLogin: async (snapshot, expected) => {
      if (options.failCredential) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      if ((current?.accessToken ?? null) !== expected) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      loginWrites += 1
      current = snapshot
    },
    clearLogin: async (expected) => {
      if (options.failCredential) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      if ((current?.accessToken ?? null) !== expected) {
        throw new Error('The Cursor login changed before it could be updated.')
      }
      current = null
    },
    fetchUsage: async (session) => {
      const id = cursorLoginSubject(session.accessToken)
      if (options.pauseUsage) {
        await options.pauseUsage()
      }
      if (options.failUsage?.has(id)) {
        throw new Error('offline')
      }
      if (options.errorUsage?.has(id)) {
        return { status: 'error', error: 'HTTP 401' }
      }
      return usage.get(id) ?? remaining
    },
    login: async () => {
      options.onLogin?.()
      await options.waitForLogin?.()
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
    setLogin: (next: CursorLoginSnapshot | null) => {
      current = next
    },
    writes: () => writes,
    loginWrites: () => loginWrites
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

it('keeps a known shared pool when a usage read returns an error', async () => {
  const shared: CursorUsageInput = { ...remaining, sharedPool: true }
  const errorUsage = new Set<string>()
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', shared],
      ['user-b', remaining]
    ]),
    errorUsage
  })
  expect((await rig.pool.list()).sharedPool).toBe(true)
  errorUsage.add('user-a')
  expect((await rig.pool.refresh('user-a')).sharedPool).toBe(true)
  noteCursorSessionLogin('chat-1', 'user-a')
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: false, nextId: 'user-a' })
  expect(rig.subject()).toBe('user-a')
})

it('keeps the launch login when the switch cannot be saved', async () => {
  let failWrite = false
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    failWrite: () => failWrite
  })
  await rig.pool.list()
  noteCursorSessionLogin('chat-1', 'user-a')
  failWrite = true
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: false, nextId: null })
  expect(cursorSessionLogin('chat-1')).toBe('user-a')
  expect(rig.subject()).toBe('user-a')
  failWrite = false
  expect(await rig.pool.onQuotaFailure('chat-1')).toEqual({ retry: true, nextId: 'user-b' })
  expect(rig.subject()).toBe('user-b')
})

it('does not restore a login that was logged out while sign-in was open', async () => {
  let releaseLogin: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    releaseLogin = resolve
  })
  let opened: () => void = () => undefined
  const started = new Promise<void>((resolve) => {
    opened = resolve
  })
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    failLogin: true,
    onLogin: () => opened(),
    waitForLogin: () => gate
  })
  const pending = rig.pool.add()
  await started
  await rig.pool.logout('user-a')
  expect(rig.subject()).toBe('user-b')
  releaseLogin()
  await pending
  expect(rig.vault().accounts.find((item) => item.id === 'user-a')?.session).toBeNull()
  expect(rig.subject()).toBe('user-b')
})

it('does not write the keychain while a spawn hold is active', async () => {
  let releasePause: () => void = () => undefined
  const paused = new Promise<void>((resolve) => {
    releasePause = resolve
  })
  let entered: () => void = () => undefined
  const waiting = new Promise<void>((resolve) => {
    entered = resolve
  })
  let used = false
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', exhausted],
      ['user-b', remaining]
    ]),
    pauseUsage: async () => {
      if (used) {
        return
      }
      used = true
      entered()
      await paused
    }
  })
  const pending = rig.pool.list()
  await waiting
  armCursorLoginSpawnHoldForTests('chat-1')
  releasePause()
  for (let step = 0; step < 8; step += 1) {
    await Promise.resolve()
  }
  expect(rig.loginWrites()).toBe(0)
  expect(rig.subject()).toBe('user-a')
  releaseCursorLoginAcrossSpawn('chat-1')
  await pending
  expect(rig.subject()).toBe('user-b')
})

it('retries a later prompt after the first prompt used its one resend', async () => {
  const rig = harness({
    accounts: [
      account('user-a', 'a@example.com'),
      account('user-b', 'b@example.com'),
      account('user-c', 'c@example.com')
    ]
  })
  noteCursorSessionLogin('chat-1', 'user-a')
  expect((await rig.pool.onQuotaFailure('chat-1', 'turn-1')).retry).toBe(true)
  expect((await rig.pool.onQuotaFailure('chat-1', 'turn-1')).retry).toBe(false)
  expect((await rig.pool.onQuotaFailure('chat-1', 'turn-2')).retry).toBe(true)
})

it('does not persist a quota hold for an account exhausted only by its reading', async () => {
  const rig = harness({
    accounts: [
      account('user-a', 'a@example.com'),
      account('user-b', 'b@example.com'),
      account('user-c', 'c@example.com')
    ],
    usage: new Map<string, CursorUsageInput>([['user-a', exhausted]])
  })
  await rig.pool.list()
  noteCursorSessionLogin('chat-1', 'user-b')
  await rig.pool.onQuotaFailure('chat-1')
  expect(rig.vault().accounts.find((item) => item.id === 'user-a')?.quotaHeld).toBe(false)
  expect(rig.vault().accounts.find((item) => item.id === 'user-b')?.quotaHeld).toBe(true)
})

it('keeps a later included reset after an earlier one has passed', async () => {
  let now = 0
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    now: () => now,
    usage: new Map<string, CursorUsageInput>([
      [
        'user-a',
        {
          status: 'ok',
          buckets: [
            { name: 'Cursor Models', usedPercent: 10, resetsAt: 10 },
            { name: 'Other Models', usedPercent: 10, resetsAt: 20 }
          ]
        }
      ],
      [
        'user-b',
        {
          status: 'ok',
          buckets: [{ name: 'Cursor Models', usedPercent: 10, resetsAt: 30 }]
        }
      ]
    ])
  })
  expect((await rig.pool.list()).soonestResetAtMs).toBe(10)
  now = 11
  expect((await rig.pool.reorder(['user-b', 'user-a'])).soonestResetAtMs).toBe(20)
})

it('does not launch as or display a login the keychain did not install', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    usage: new Map<string, CursorUsageInput>([
      ['user-a', exhausted],
      ['user-b', remaining]
    ]),
    failCredential: true
  })
  const listed = await rig.pool.list()
  expect(listed.error).toBe('The Cursor login changed before it could be updated.')
  expect(listed.consumingId).toBe('user-a')
  expect(listed.accounts.find((item) => item.id === 'user-a')?.consuming).toBe(true)
  expect(listed.accounts.find((item) => item.id === 'user-b')?.consuming).toBe(false)
  expect(await rig.pool.prepareLaunch()).toEqual({ key: 'user-a', target: 'user-a' })
  expect(rig.subject()).toBe('user-a')
})

it('keeps the saved session when the login cannot be cleared', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    failCredential: true
  })
  const state = await rig.pool.logout('user-a')
  expect(state.error).toBe('The Cursor login changed before it could be updated.')
  expect(rig.vault().accounts[0]?.session).not.toBeNull()
  expect(rig.subject()).toBe('user-a')
})

it('puts a removed account back when the login cannot be changed', async () => {
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    failCredential: true
  })
  const state = await rig.pool.remove('user-a')
  expect(state.accounts.map((item) => item.id)).toEqual(['user-a'])
  expect(rig.subject()).toBe('user-a')
})

it('keeps the usage reading when remove cannot change the login', async () => {
  const shared: CursorUsageInput = { ...remaining, sharedPool: true }
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    usage: new Map([['user-a', shared]]),
    failCredential: true
  })
  expect((await rig.pool.list()).sharedPool).toBe(true)
  const state = await rig.pool.remove('user-a')
  expect(state.error).toBe('The Cursor login changed before it could be updated.')
  expect(state.sharedPool).toBe(true)
  expect(state.accounts[0]?.usage).not.toBeNull()
})

it('restores the previous login when the new account cannot be saved', async () => {
  let vaultWrites = 0
  const rig = harness({
    accounts: [account('user-a', 'a@example.com')],
    loginAs: login('user-b', 'b@example.com'),
    failWrite: () => vaultWrites++ > 0
  })
  const state = await rig.pool.add()
  expect(state.error).toBe('Could not update the Cursor accounts.')
  expect(rig.subject()).toBe('user-a')
  expect(rig.vault().accounts.map((item) => item.id)).toEqual(['user-a'])
})

it('preserves a newly signed-in login when remove runs before add finishes', async () => {
  let entered!: () => void
  let release!: () => void
  const enteredLogin = new Promise<void>((resolve) => {
    entered = resolve
  })
  const waitForLogin = new Promise<void>((resolve) => {
    release = resolve
  })
  const rig = harness({
    accounts: [account('user-a', 'a@example.com'), account('user-b', 'b@example.com')],
    onLogin: () => entered(),
    waitForLogin: () => waitForLogin
  })
  const adding = rig.pool.add()
  await enteredLogin
  // Keychain receives the new sign-in before the login subprocess exits.
  rig.setLogin(login('user-c', 'c@example.com'))
  await rig.pool.remove('user-a')
  release()
  const state = await adding
  expect(state.accounts.map((item) => item.id)).toEqual(['user-b', 'user-c'])
})
