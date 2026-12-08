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

/** A create of `sessionId` that commits the chat, or fails before committing it. */
function launch(
  sessionId: string,
  accountId: string | undefined,
  outcome: 'commits' | 'fails' | Promise<'commits' | 'fails'> = 'commits'
) {
  return createWithLaunchClaudeAccount({
    db,
    sessionId,
    accountId,
    ensureHost: async () => {},
    exists: (id) => chats.has(id),
    create: async () => {
      if ((await outcome) === 'fails') {
        return { ok: false }
      }
      chats.add(sessionId)
      return { ok: true }
    }
  })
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

it('never rebinds an existing chat, even when the session host was not installed yet', async () => {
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

it('removes the binding of a create that failed before committing the chat', async () => {
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
  // A later create without --account follows the bot or host selection.
  await launch('session-1', undefined)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('clears a binding a crash left before a create naming no account', async () => {
  db.recordLaunchClaudeAccount('session-1', 'work')
  await launch('session-1', undefined)
  expect(launchClaudeAccountOf(db, 'session-1')).toBeNull()
})

it('refuses a concurrent create of the same id on another account; a same-account retry joins', async () => {
  let finish = (_outcome: 'commits' | 'fails'): void => {}
  const first = launch(
    'session-1',
    'work',
    new Promise((done) => {
      finish = done
    })
  )
  await expect(launch('session-1', 'personal')).rejects.toBeInstanceOf(
    AgentLaunchSessionAlreadyExistsError
  )
  await expect(launch('session-1', undefined)).rejects.toBeInstanceOf(
    AgentLaunchSessionAlreadyExistsError
  )
  // The retry fails while the first create is still running; the first create's account stays.
  await launch('session-1', 'work', 'fails')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
  finish('commits')
  await first
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('work')
})
