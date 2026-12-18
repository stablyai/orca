import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { carryGoogleSetupToNewHome } from '../bots/bot-chat-replacement'
import { ensureGoogleSetupWaitingCard, writeGoogleSetupCards } from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(
  (): { runs: GoogleSetupRuns | null; writes: string[]; failing: boolean } => ({
    runs: null,
    writes: [],
    failing: false
  })
)
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../bots/bot-chat-status-line', () => ({
  writeInChatChecked: async (sessionId: string | undefined) => {
    if (!sessionId || state.failing) {
      return false
    }
    state.writes.push(sessionId)
    return true
  }
}))

describe('Google setup run after the Home Chat is replaced', () => {
  let dir: string
  let runs: GoogleSetupRuns
  let n = 0
  let botId: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-google-home-replaced-'))
    runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    state.runs = runs
    state.writes = []
    state.failing = false
    // The card bookkeeping is per bot, so each test gets its own.
    botId = `bot-${++n}`
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** The run of the report: started in Home chat-A, branding active. */
  const startedInChatA = (home: GoogleSetupRun['home'] = 'owner'): void => {
    const first = runs.apply(botId, 'bot', { action: 'start', mode: 'guide-browser', home })
    writeGoogleSetupCards('chat-A', null, first)
    for (const step of ['account', 'project', 'apis'] as const) {
      runs.apply(botId, 'bot', { action: 'step', step, status: 'done' })
    }
    const before = runs.get(botId)!
    const next = runs.apply(botId, 'bot', { action: 'step', step: 'branding', status: 'active' })
    writeGoogleSetupCards('chat-A', before, next)
    state.writes = []
  }

  it('writes a repeated step or start into a Home that holds none of the run’s cards', () => {
    startedInChatA()
    const repeat = (): GoogleSetupRun => {
      const before = runs.get(botId)!
      const next = runs.apply(botId, 'bot', { action: 'step', step: 'branding', status: 'active' })
      // The same two calls the RPC handler makes.
      expect(writeGoogleSetupCards('chat-B', before, next)).toEqual([])
      ensureGoogleSetupWaitingCard('chat-B', next)
      return next
    }
    repeat()
    expect(state.writes).toEqual(['chat-B'])
    // The next repeat finds the card there and writes no second copy.
    repeat()
    expect(state.writes).toEqual(['chat-B'])
  })

  it('writes the waiting card into the new Home when the Home is replaced, once', () => {
    startedInChatA()
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    expect(state.writes).toEqual(['chat-B'])
    // A follow-up call from the new Home adds nothing.
    ensureGoogleSetupWaitingCard('chat-B', runs.get(botId))
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    expect(state.writes).toEqual(['chat-B'])
  })

  it('leaves a teammate’s run alone when the owner’s Home is replaced', () => {
    startedInChatA({ accountId: 'teammate-1' })
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    expect(state.writes).toEqual([])
    // And the owner's run when the teammate's Home is replaced.
    const ownerBot = `${botId}-owner`
    runs.apply(ownerBot, 'bot', { action: 'start', mode: 'guide-browser', home: 'owner' })
    carryGoogleSetupToNewHome(ownerBot, { accountId: 'teammate-1' }, 'chat-T')
    expect(state.writes).toEqual([])
  })

  it('writes nothing for a run that has finished or stopped', () => {
    startedInChatA()
    runs.apply(botId, 'owner', { action: 'cancel' })
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    ensureGoogleSetupWaitingCard('chat-B', runs.get(botId))
    expect(state.writes).toEqual([])
  })

  it('writes a card that a real change calls for into the new Home, not the old one', () => {
    startedInChatA()
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    state.writes = []
    const before = runs.get(botId)!
    const next = runs.apply(botId, 'bot', { action: 'need-user', step: 'links', note: 'Add links' })
    writeGoogleSetupCards('chat-B', before, next)
    expect(state.writes).toEqual(['chat-B'])
  })

  it('writes the card again on the next call when the first one did not land', async () => {
    startedInChatA()
    state.failing = true
    carryGoogleSetupToNewHome(botId, 'owner', 'chat-B')
    await new Promise((resolve) => setTimeout(resolve, 0))
    state.failing = false
    ensureGoogleSetupWaitingCard('chat-B', runs.get(botId))
    expect(state.writes).toEqual(['chat-B'])
  })

  it('writes nothing when there is no chat to write in', () => {
    startedInChatA()
    ensureGoogleSetupWaitingCard(undefined, runs.get(botId))
    expect(state.writes).toEqual([])
  })
})
