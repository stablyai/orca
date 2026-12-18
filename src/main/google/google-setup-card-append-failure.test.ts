import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ensureGoogleSetupWaitingCard,
  writeGoogleSetupCards,
  rewriteGoogleSetupWaitingCard
} from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(() => ({
  runs: null as GoogleSetupRuns | null,
  appends: [] as string[],
  bodies: [] as unknown[],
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
    appendAgentStart: async (destination: { sessionId: string }, entry: { body: unknown }) => {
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
      state.bodies.push(entry.body)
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
    state.bodies = []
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

  it('saves nothing in the run before it writes, so an interruption leaves it as it was', () => {
    const run = runs.apply('bot-no-save', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    const stamp = vi.spyOn(runs, 'stampCards')
    ensureGoogleSetupWaitingCard('chat-B', run)
    expect(stamp).not.toHaveBeenCalled()
    expect(runs.get('bot-no-save')).toEqual(run)
  })

  it('writes the card at the copy the run already names', async () => {
    runs.apply('bot-copy', 'bot', { action: 'start', mode: 'guide-browser', home: 'owner' })
    // Two earlier copies of the path card: the run names copy 1.
    runs.stampCards('bot-copy', [
      { botId: 'bot-copy', runId: runs.get('bot-copy')!.id, card: 'path' }
    ])
    runs.stampCards('bot-copy', [
      { botId: 'bot-copy', runId: runs.get('bot-copy')!.id, card: 'path' }
    ])
    const named = runs.get('bot-copy')!
    state.failAppend = false
    ensureGoogleSetupWaitingCard('chat-B', named)
    await settle()
    expect(state.bodies.at(-1)).toMatchObject({ googleSetup: { card: 'path', copy: 1 } })
    expect(runs.get('bot-copy')).toEqual(named)
  })

  it('writes the copy the run names when a newer copy of a landed card failed', async () => {
    const run = runs.apply('bot-keep-landed', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    state.failAppend = false
    writeGoogleSetupCards('chat-B', null, run)
    await settle()
    expect(state.appends).toEqual(['chat-B'])

    // The card written again as copy 1, which fails: the run names it, so it is written again.
    state.failAppend = true
    writeGoogleSetupCards('chat-B', null, run)
    await settle()

    state.failAppend = false
    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-keep-landed'))
    await settle()
    expect(state.appends).toEqual(['chat-B', 'chat-B'])
    expect(state.bodies.at(-1)).toMatchObject({ googleSetup: { copy: 1 } })
  })

  it('writes the newer copy the run names after a put-back write failed, since the older one went quiet', async () => {
    const run = runs.apply('bot-newer-copy', 'bot', {
      action: 'start',
      mode: 'guide-browser',
      home: 'owner'
    })
    state.failAppend = false
    ensureGoogleSetupWaitingCard('chat-B', run)
    await settle()
    expect(state.bodies).toHaveLength(1)

    // The card put back at the bottom is copy 1, and its append fails.
    state.failAppend = true
    runs.apply('bot-newer-copy', 'bot', { action: 'step', step: 'account', status: 'active' })
    rewriteGoogleSetupWaitingCard('chat-B', runs.get('bot-newer-copy')!)
    await settle()

    state.failAppend = false
    ensureGoogleSetupWaitingCard('chat-B', runs.get('bot-newer-copy'))
    await settle()
    expect(state.bodies).toHaveLength(2)
  })
})
