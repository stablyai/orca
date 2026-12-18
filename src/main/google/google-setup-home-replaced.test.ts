import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { carryGoogleSetupToNewHome } from '../bots/bot-chat-replacement'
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

  const started = (botId: string, home: 'owner' | { accountId: string }): void => {
    runs.apply(botId, 'bot', { action: 'start', mode: 'guide-browser', home })
  }

  it('writes the waiting card into the new Home once, as a new copy, and not twice', async () => {
    started('bot-owner', 'owner')
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    carryGoogleSetupToNewHome('bot-owner', 'owner', 'chat-B')
    await settle()
    expect(state.writes).toEqual([{ chat: 'chat-B', copy: undefined }])
    // The old Home's card goes quiet: the run now names a newer copy than it.
    expect(runs.get('bot-owner')?.cardCopies?.path).toBe(0)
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
