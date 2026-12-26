import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentLaunchSessionAlreadyExistsError } from '#shared/agent-launch/contracts/agent-launch-session-already-exists'
import { OrchestrationDb } from '../orchestration-db'
import {
  createWithLaunchClaudeAccount,
  launchClaudeAccountOf
} from './launch-claude-account-lookup'

// A crash can leave a binding for an id whose chat was never founded; a create naming no account,
// a launch's or a plain one, must clear it before the chat is founded.
let directory: string
let db: OrchestrationDb
/** Chats the fake host has committed. */
let chats: Set<string>

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-launch-account-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  chats = new Set()
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it('never founds a chat on a crash-left binding when clearing it failed', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  let installs = 0
  const created = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    // The first install fails; the create's own install then succeeds.
    ensureHost: async () => {
      installs += 1
      if (installs === 1) {
        throw new Error('the host did not install')
      }
    },
    exists: (id) => chats.has(id),
    create: async (assertBound) => {
      assertBound()
      chats.add('session-1')
      return { ok: true }
    }
  })
  await expect(created).rejects.toThrow('could not be started on its Claude account')
  expect(chats.has('session-1')).toBe(false)
})

it('holds a plain create joining a launch until the launch has cleared a crash-left binding', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  let installed = (): void => {}
  const installing = new Promise<void>((done) => {
    installed = done
  })
  const first = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    // The host is installed, but the launch still waits for its backfill.
    ensureHost: () => installing,
    exists: (id) => chats.has(id),
    create: async () => ({ ok: false })
  })
  let seen: string | null | undefined
  const plain = createWithLaunchClaudeAccount({
    db: null,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => {
      // The plain create founds the chat on whatever binding it reads now.
      seen = launchClaudeAccountOf(db, 'session-1')
      chats.add('session-1')
      return { ok: true }
    }
  })
  await Promise.resolve()
  expect(seen).toBeUndefined()
  installed()
  await expect(plain).resolves.toEqual({ ok: true })
  await first
  expect(seen).toBeNull()
})

it('clears a crash-left binding before a plain Claude create founds the chat', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  let seen: string | null | undefined
  await createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => {
      seen = launchClaudeAccountOf(db, 'session-1')
      chats.add('session-1')
      return { ok: true }
    }
  })
  expect(seen).toBeNull()
})

it('lets a plain create reach an existing chat when the shared binding step failed', async () => {
  chats.add('session-1')
  const first = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {
      throw new Error('the host did not install')
    },
    exists: (id) => chats.has(id),
    create: async () => ({ ok: false })
  })
  const plain = createWithLaunchClaudeAccount({
    db: null,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => ({ ok: true })
  })
  await expect(plain).resolves.toEqual({ ok: true })
  await first
})

it('founds a plain create of a fresh id when the store cannot write but holds no binding', async () => {
  // Another connection holds the write lock: a delete fails, a read still answers.
  const locked = {
    launchClaudeAccounts: {
      getLaunchClaudeAccount: (id: string) => db.launchClaudeAccounts.getLaunchClaudeAccount(id),
      recordLaunchClaudeAccount: () => {
        throw new Error('database is locked')
      },
      deleteLaunchClaudeAccount: () => {
        throw new Error('database is locked')
      }
    }
  }
  const result = await createWithLaunchClaudeAccount({
    db: locked,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => {
      chats.add('session-1')
      return { ok: true }
    }
  })
  expect(result.ok).toBe(true)
  expect(chats.has('session-1')).toBe(true)
})

it.each([
  ['with no create of the id running', false],
  ['beside a launch of the id on another account', true]
])("answers a plain create with the host's own install failure %s", async (_name, beside) => {
  const hostError = new Error('the session journal could not open')
  let release = (): void => {}
  const launch = beside
    ? createWithLaunchClaudeAccount({
        db: null,
        sessionId: 'session-1',
        accountId: 'work',
        ensureHost: async () => {},
        exists: () => false,
        create: () =>
          new Promise<{ ok: boolean }>((done) => {
            release = () => done({ ok: false })
          })
      })
    : null
  const plain = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {
      throw hostError
    },
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => ({ ok: true })
  })
  try {
    // Not "the chat is still starting": no chat is starting because of this create.
    await expect(plain).rejects.toBe(hostError)
  } finally {
    release()
    await launch
  }
})

it('clears a crash-left binding and founds a plain create once a failed host install recovers', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  let installs = 0
  const result = await createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: undefined,
    // Only the first install fails.
    ensureHost: async () => {
      installs += 1
      if (installs === 1) {
        throw new Error('the session journal could not open')
      }
    },
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => {
      chats.add('session-1')
      return { ok: true }
    }
  })
  expect(result.ok).toBe(true)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('still refuses a plain create when the host installs but the crash-left binding stays', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  const stuck = {
    launchClaudeAccounts: {
      getLaunchClaudeAccount: (id: string) => db.launchClaudeAccounts.getLaunchClaudeAccount(id),
      recordLaunchClaudeAccount: () => {},
      deleteLaunchClaudeAccount: () => {
        throw new Error('database is locked')
      }
    }
  }
  const plain = createWithLaunchClaudeAccount({
    db: stuck,
    sessionId: 'session-1',
    accountId: undefined,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    plain: true,
    create: async () => ({ ok: true })
  })
  await expect(plain).rejects.toBeInstanceOf(AgentLaunchSessionAlreadyExistsError)
})
