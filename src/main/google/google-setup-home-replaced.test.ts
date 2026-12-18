import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  carryGoogleSetupToNewHome,
  handOverReplacedBotChatRuns
} from '../bots/bot-chat-replacement'
import { isNewestGoogleSetupCard } from '../../shared/google/google-setup-card'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(() => ({
  runs: null as GoogleSetupRuns | null,
  writes: [] as { chat: string; copy: number | undefined }[],
  land: true
}))
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    captureAgentStartDestination: async (chat: string) => ({ sessionId: chat }),
    appendAgentStart: async (
      destination: { sessionId: string },
      line: { body: { googleSetup?: { copy?: number } } },
      _observedAt: number
    ) => {
      state.writes.push({ chat: destination.sessionId, copy: line.body.googleSetup?.copy })
      return state.land
    }
  })
}))

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

describe('replacing a Home Chat while a Google setup waits on its owner', () => {
  let dir: string
  let runs: GoogleSetupRuns
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-google-home-replaced-'))
    runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    state.runs = runs
    state.writes = []
    state.land = true
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  // The run as it is while its path card sits in the Home that is about to be replaced.
  const started = (botId: string, home: 'owner' | { accountId: string }): void => {
    runs.apply(botId, 'bot', { action: 'start', mode: 'guide-browser', home })
    const run = runs.get(botId)
    if (run) {
      runs.stampCards(botId, [{ botId, runId: run.id, card: 'path' }])
    }
  }

  it('writes the waiting card into the new Home once, as a new copy, and not twice', async () => {
    started('bot-owner', 'owner')
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    await settle()
    expect(state.writes).toEqual([{ chat: 'chat-B', copy: 1 }])
    // The old Home's card (the first copy) goes quiet: the run now names a newer copy than it.
    const run = runs.get('bot-owner')!
    expect(run.cardCopies?.path).toBe(1)
    expect(isNewestGoogleSetupCard(run, { botId: 'bot-owner', runId: run.id, card: 'path' })).toBe(
      false
    )
    expect(
      isNewestGoogleSetupCard(run, { botId: 'bot-owner', runId: run.id, card: 'path', copy: 1 })
    ).toBe(true)
  })

  it('writes the card again on the next ask when the journal answered false to the first write', async () => {
    started('bot-owner', 'owner')
    state.land = false
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    await settle()
    state.land = true
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    await settle()
    expect(state.writes.map((write) => write.chat)).toEqual(['chat-B', 'chat-B'])
    // A landed write is not repeated.
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    await settle()
    expect(state.writes).toHaveLength(2)
  })

  it('carries the card when the Home replacement itself runs, whatever chat it replaced', async () => {
    started('bot-owner', 'owner')
    await handOverReplacedBotChatRuns(
      {} as never,
      { id: 'bot-owner' } as never,
      null,
      'chat-B',
      'owner'
    )
    await settle()
    expect(state.writes).toEqual([{ chat: 'chat-B', copy: 1 }])
  })

  it("does not write for a teammate's run, or a run that has finished", async () => {
    started('bot-teammate', { accountId: 'teammate-1' })
    carryGoogleSetupToNewHome('bot-teammate', 'owner', 'chat-B')

    started('bot-done', 'owner')
    runs.apply('bot-done', 'owner', { action: 'cancel' })
    carryGoogleSetupToNewHome('bot-done', 'owner', 'chat-B')

    await settle()
    expect(state.writes).toEqual([])
  })
})
