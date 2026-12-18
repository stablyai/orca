import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureGoogleSetupWaitingCard,
  rewriteGoogleSetupWaitingCard
} from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(() => ({
  runs: null as GoogleSetupRuns | null,
  appends: [] as string[],
  failAppend: true,
  appendResult: true,
  hold: null as null | { release: (ok: boolean) => void }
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
      if (state.hold) {
        const held = state.hold
        state.hold = null
        await new Promise<void>((resolve, reject) =>
          Object.assign(held, {
            release: (ok: boolean) => (ok ? resolve() : reject(new Error('late')))
          })
        )
      }
      if (state.failAppend) {
        throw new Error('journal unavailable')
      }
      if (!state.appendResult) {
        return false
      }
      state.appends.push(destination.sessionId)
      return true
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
    state.appendResult = true
    state.hold = null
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

  it('keeps a newer card that landed when an older write fails late', async () => {
    const run = runs.apply('bot-late-failure', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    state.failAppend = false
    const first = { release: (_ok: boolean): void => undefined }
    state.hold = first
    rewriteGoogleSetupWaitingCard('chat-B', run)
    await settle()
    // The second write is not held and lands; the first then fails.
    runs.apply('bot-late-failure', 'bot', { action: 'step', step: 'account', status: 'active' })
    rewriteGoogleSetupWaitingCard('chat-B', runs.get('bot-late-failure')!)
    await settle()
    expect(state.appends).toEqual(['chat-B'])
    first.release(false)
    await settle()
    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-late-failure'))
    await settle()
    expect(state.appends).toEqual(['chat-B'])
  })

  it('is written again when the host reports it appended nothing', async () => {
    const run = runs.apply('bot-append-false', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    state.failAppend = false
    state.appendResult = false
    ensureGoogleSetupWaitingCard('chat-B', run)
    await settle()
    expect(state.appends).toEqual([])

    state.appendResult = true
    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-append-false'))
    await settle()
    expect(state.appends).toEqual(['chat-B'])
  })

  it('does not throw when saving the run fails, so the change around it still goes on', () => {
    const run = runs.apply('bot-save-fails', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    vi.spyOn(runs, 'stampCards').mockImplementation(() => {
      throw new Error('disk full')
    })
    expect(() => ensureGoogleSetupWaitingCard('chat-B', run)).not.toThrow()
    expect(state.appends).toEqual([])
  })
})
