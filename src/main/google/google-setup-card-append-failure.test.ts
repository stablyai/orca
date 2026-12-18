import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureGoogleSetupWaitingCard } from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(() => ({
  runs: null as GoogleSetupRuns | null,
  appends: [] as string[],
  failAppend: true
}))
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
// The host's append is asynchronous: it fails after the destination was captured.
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart: async (destination: { sessionId: string }) => {
      if (state.failAppend) {
        throw new Error('journal unavailable')
      }
      state.appends.push(destination.sessionId)
    }
  })
}))

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('a Google setup card whose journal append fails afterwards', () => {
  let dir: string
  let runs: GoogleSetupRuns
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-google-append-failure-'))
    runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    state.runs = runs
    state.appends = []
    state.failAppend = true
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })

  it('is written again on the next call, and not a third time once it landed', async () => {
    const run = runs.apply('bot-append-failure', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    ensureGoogleSetupWaitingCard('chat-B', run)
    await settle()
    expect(state.appends).toEqual([])

    state.failAppend = false
    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-append-failure'))
    await settle()
    expect(state.appends).toEqual(['chat-B'])

    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-append-failure'))
    await settle()
    expect(state.appends).toEqual(['chat-B'])
  })
})
