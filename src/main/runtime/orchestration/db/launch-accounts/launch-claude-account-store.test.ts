import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentLaunchSessionAlreadyExistsError } from '#shared/agent-launch/contracts/agent-launch-session-already-exists'
import {
  claudeAccountPinFor,
  installClaudeAccountPins
} from '../../../../claude-accounts/profiles/routing/claude-account-pins'
import { OrchestrationDb } from '../orchestration-db'
import {
  createWithLaunchClaudeAccount,
  launchClaudeAccountOf
} from './launch-claude-account-lookup'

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
  installClaudeAccountPins(undefined)
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

type Outcome = 'commits' | 'fails' | 'throws' | 'unknown'

/** A create of `sessionId` that checks its binding once its host is installed, then commits the
 *  chat, fails before committing it, throws after committing it, or commits it and then cannot
 *  confirm its tab. */
function launch(
  sessionId: string,
  accountId: string | undefined,
  outcome: Outcome | Promise<Outcome> = 'commits'
) {
  return createWithLaunchClaudeAccount({
    db,
    sessionId,
    accountId,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    create: async (assertBound) => {
      assertBound()
      const result = await outcome
      if (result === 'fails') {
        return { ok: false, refusal: { code: 'agent_session_conflict' } }
      }
      chats.add(sessionId)
      if (result === 'throws') {
        throw new Error('the reply was lost after the chat committed')
      }
      return result === 'unknown'
        ? { ok: false, refusal: { code: 'agent_session_operation_unknown' } }
        : { ok: true }
    }
  })
}

function later(): { outcome: Promise<Outcome>; finish: (outcome: Outcome) => void } {
  let finish = (_outcome: Outcome): void => {}
  const outcome = new Promise<Outcome>((done) => {
    finish = done
  })
  return { outcome, finish }
}

it('keeps a chat on its --account after a restart, ahead of its bot account', async () => {
  await launch('session-1', 'work')
  db.close()
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  installClaudeAccountPins({
    bot: () => 'personal',
    launch: (sessionId) => launchClaudeAccountOf(db, sessionId)
  })
  const botHome = { workspaceId: 'bot-home', wslDistro: null }
  expect(claudeAccountPinFor(botHome, 'session-1')).toBe('work')
  expect(claudeAccountPinFor(botHome, 'session-2')).toBe('personal')
})

it('binds before the create starts, so the chat is founded on its account', async () => {
  let seen: string | null = null
  await createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: 'work',
    ensureHost: async () => {},
    exists: () => false,
    create: async () => {
      // The create resolves the chat's account home from the binding before it installs the host.
      seen = launchClaudeAccountOf(db, 'session-1')
      chats.add('session-1')
      return { ok: true }
    }
  })
  expect(seen).toBe('work')
})

it('never rebinds an existing chat: it binds only once the host that knows the chat is installed', async () => {
  await launch('session-1', 'work')
  // The store reads the chat only once the host is installed.
  let installed = false
  const refused = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: 'personal',
    ensureHost: async () => {
      installed = true
    },
    exists: (id) => installed && chats.has(id),
    create: async () => ({ ok: false })
  })
  await expect(refused).resolves.toEqual({ ok: false })
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('binds nothing when the host fails to install, and the create refuses through its own handling', async () => {
  const created = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: 'work',
    ensureHost: async () => {
      throw new Error('the host could not start')
    },
    exists: () => false,
    // Stands in for the create's pre-commit refusal boundary around its host step.
    create: async (assertBound) => {
      try {
        assertBound()
      } catch (error) {
        return { ok: false, refusal: String(error) }
      }
      chats.add('session-1')
      return { ok: true, refusal: '' }
    }
  })
  await expect(created).resolves.toMatchObject({ ok: false })
  expect(chats.has('session-1')).toBe(false)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('removes the binding of a create that failed before committing the chat', async () => {
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
  // A later create without --account follows the bot or host selection.
  await launch('session-1', undefined)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('keeps the binding when the create was refused after reserving its chat record', async () => {
  const pending = later()
  const first = launch('session-1', 'work', pending.outcome)
  await Promise.resolve()
  // An eager start reserves the record before Claude starts; Claude then failed to start.
  chats.add('session-1')
  pending.finish('fails')
  await first
  // The record was founded on this account, so a retry or a later start of it stays there.
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('keeps the binding when the create threw after its chat committed', async () => {
  await expect(launch('session-1', 'work', 'throws')).rejects.toThrow('reply was lost')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('keeps the binding when the chat committed but its tab could not be confirmed', async () => {
  await launch('session-1', 'work', 'unknown')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('keeps the binding when a same-account peer threw after committing and the last one was refused', async () => {
  const pending = later()
  const first = launch('session-1', 'work', pending.outcome)
  await Promise.resolve()
  const second = launch('session-1', 'work', 'throws')
  await expect(second).rejects.toThrow('reply was lost')
  pending.finish('fails')
  await first
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('clears a binding a crash left before a create naming no account', async () => {
  db.launchClaudeAccounts.recordLaunchClaudeAccount('session-1', 'work')
  await launch('session-1', undefined)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('refuses a concurrent create of the same id on another account; a same-account retry joins', async () => {
  const pending = later()
  const first = launch('session-1', 'work', pending.outcome)
  await expect(launch('session-1', 'personal')).rejects.toBeInstanceOf(
    AgentLaunchSessionAlreadyExistsError
  )
  await expect(launch('session-1', undefined)).rejects.toBeInstanceOf(
    AgentLaunchSessionAlreadyExistsError
  )
  // The retry fails while the first create is still running; the first create's account stays.
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
  pending.finish('commits')
  await first
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('refuses a plain create that could found the chat, and lets one reach a chat that exists', async () => {
  const plain = () =>
    createWithLaunchClaudeAccount({
      db: null,
      sessionId: 'session-1',
      accountId: undefined,
      ensureHost: async () => {},
      exists: (id) => chats.has(id),
      create: async () => ({ ok: true }),
      plain: true
    })
  const pending = later()
  const first = launch('session-1', 'work', pending.outcome)
  await expect(plain()).rejects.toBeInstanceOf(AgentLaunchSessionAlreadyExistsError)
  // A replay of a create that already made the chat is not held off.
  chats.add('session-1')
  await expect(plain()).resolves.toEqual({ ok: true })
  pending.finish('fails')
  await first
})
