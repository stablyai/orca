import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  claudeAccountPinFor,
  installClaudeAccountPins
} from '../../../../claude-accounts/profiles/routing/claude-account-pins'
import { OrchestrationDb } from '../orchestration-db'
import {
  bindLaunchClaudeAccount,
  confirmLaunchClaudeAccount,
  launchClaudeAccountOf
} from './launch-claude-account-lookup'

let directory: string
let db: OrchestrationDb

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-launch-account-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})

afterEach(() => {
  installClaudeAccountPins(undefined)
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

it('keeps a chat on its --account after a restart, ahead of its bot account', () => {
  bindLaunchClaudeAccount(db, 'session-1', 'work')
  confirmLaunchClaudeAccount(db, 'session-1', 'work')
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

it('lets a later create of the same id replace the account a failed create bound', () => {
  // The first create bound work and was refused; the retry asks for personal and succeeds.
  bindLaunchClaudeAccount(db, 'session-1', 'work')
  bindLaunchClaudeAccount(db, 'session-1', 'personal')
  confirmLaunchClaudeAccount(db, 'session-1', 'personal')
  expect(launchClaudeAccountOf(db, 'session-1')).toBe('personal')
  expect(launchClaudeAccountOf(db, 'session-2')).toBeNull()
})
