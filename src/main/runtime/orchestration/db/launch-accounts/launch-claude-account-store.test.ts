import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AgentLaunchSessionAlreadyExistsError } from '../../../../../shared/agent-launch/contracts/agent-launch-session-already-exists'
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

/** A create of `sessionId` that binds once its host is installed, then commits the chat, fails
 *  before committing it, or throws after committing it. */
function launch(
  sessionId: string,
  accountId: string | undefined,
  outcome: Outcome | Promise<Outcome> = 'commits'
) {
  return createWithLaunchClaudeAccount({
    db,
    sessionId,
    accountId,
    exists: (id) => chats.has(id),
    create: async (bind) => {
      bind()
      const result = await outcome
      if (result === 'fails') {
        return { ok: false }
      }
      chats.add(sessionId)
      if (result === 'throws') {
        throw new Error('the reply was lost after the chat committed')
      }
      return { ok: true }
    }
  })
}
type Outcome = 'commits' | 'fails' | 'throws'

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

it('never rebinds an existing chat: it binds only once the host that knows the chat is installed', async () => {
  await launch('session-1', 'work')
  // The store reads the chat only once the host is installed.
  let installed = false
  const refused = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: 'personal',
    exists: (id) => installed && chats.has(id),
    create: async (bind) => {
      installed = true
      bind()
      return { ok: false }
    }
  })
  await expect(refused).resolves.toEqual({ ok: false })
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('binds nothing when the host fails to install, and returns the create refusal', async () => {
  const refusal = { ok: false, refusal: 'structured_agent_session_unsupported' }
  const created = createWithLaunchClaudeAccount({
    db,
    sessionId: 'session-1',
    accountId: 'work',
    exists: () => false,
    // The create turns its own host failure into a refusal and never reaches bind.
    create: async () => refusal
  })
  await expect(created).resolves.toBe(refusal)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('removes the binding of a create that failed before committing the chat', async () => {
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
  // A later create without --account follows the bot or host selection.
  await launch('session-1', undefined)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('removes its binding when another create committed the chat and this one was refused', async () => {
  const pending = later()
  const first = launch('session-1', 'work', pending.outcome)
  await Promise.resolve()
  // Some other path committed the same id; this create's refusal proves it made nothing.
  chats.add('session-1')
  pending.finish('fails')
  await first
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('keeps the binding when the create threw after its chat committed', async () => {
  await expect(launch('session-1', 'work', 'throws')).rejects.toThrow('reply was lost')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})

it('clears a binding a crash left before a create naming no account', async () => {
  db.recordLaunchClaudeAccount('session-1', 'work')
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
  // A plain create of the id, which records nothing, is refused too.
  const plain = createWithLaunchClaudeAccount({
    db: null,
    sessionId: 'session-1',
    accountId: undefined,
    create: async () => ({ ok: true })
  })
  await expect(plain).rejects.toBeInstanceOf(AgentLaunchSessionAlreadyExistsError)
  // The retry fails while the first create is still running; the first create's account stays.
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
  pending.finish('commits')
  await first
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})
