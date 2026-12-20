import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { googleSetupWaitingCard, rewriteGoogleSetupWaitingCard } from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(
  (): {
    runs: GoogleSetupRuns | null
    writeConfirmed: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<boolean>>>
  } => ({
    runs: null,
    writeConfirmed: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true)
  })
)
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../bots/bot-chat-status-line', () => ({
  writeInChat: vi.fn(),
  writeInChatConfirmed: (...args: unknown[]) => state.writeConfirmed(...args)
}))

function run(overrides: Partial<GoogleSetupRun> = {}): GoogleSetupRun {
  return {
    id: 'run-1',
    botId: 'bot-1',
    state: 'running',
    mode: 'guide-browser',
    steps: {},
    answers: {},
    startedAt: 1,
    updatedAt: 1,
    revision: 1,
    ...overrides
  }
}

const ref = { botId: 'bot-1', runId: 'run-1' }
const keyMissed = { at: 5 }

describe('googleSetupWaitingCard', () => {
  it("picks the progress card for a missed key even while the key step is the person's", () => {
    const steps: GoogleSetupRun['steps'] = { client: { status: 'active', at: 4 } }
    expect(googleSetupWaitingCard(run({ steps, keyMissed }))).toEqual({ ...ref, card: 'progress' })
    expect(googleSetupWaitingCard(run({ mode: 'guide-here', steps, keyMissed }))).toEqual({
      ...ref,
      card: 'progress'
    })
  })

  it('puts a missed key ahead of an earlier step handed to the person', () => {
    const steps: GoogleSetupRun['steps'] = {
      branding: { status: 'needs-user', at: 3 },
      client: { status: 'active', at: 4 }
    }
    expect(googleSetupWaitingCard(run({ mode: 'do-it-for-me', steps, keyMissed }))).toEqual({
      ...ref,
      card: 'progress'
    })
  })

  it('picks the handed step when no key went missing', () => {
    const steps: GoogleSetupRun['steps'] = { client: { status: 'active', at: 4 } }
    expect(googleSetupWaitingCard(run({ steps }))).toEqual({ ...ref, card: 'step', step: 'client' })
  })

  it('picks the connect card once the key step is done or skipped, whatever the missed key says', () => {
    for (const status of ['done', 'skipped'] as const) {
      const steps: GoogleSetupRun['steps'] = { client: { status, at: 4 } }
      expect(googleSetupWaitingCard(run({ mode: 'do-it-for-me', steps, keyMissed }))).toEqual({
        ...ref,
        card: 'connect'
      })
    }
  })

  it('picks the path card until the owner picks a path, after any step or sign-in waiting', () => {
    for (const mode of ['unchosen', 'guide-here'] as const) {
      expect(googleSetupWaitingCard(run({ mode }))).toEqual({ ...ref, card: 'path' })
    }
    // A step the person is on, or Take over from here with no path recorded, isn't the path's wait.
    const onAccount: GoogleSetupRun['steps'] = { account: { status: 'active', at: 2 } }
    expect(googleSetupWaitingCard(run({ mode: 'unchosen', steps: onAccount }))).toEqual({
      ...ref,
      card: 'step',
      step: 'account'
    })
    expect(googleSetupWaitingCard(run({ mode: 'do-it-for-me' }))).toBeNull()
    // A typed path counts as picked; an imported app goes on to its sign-in.
    const typed = { path: { values: ['guide-here'], at: 2, typed: true as const } }
    expect(googleSetupWaitingCard(run({ mode: 'guide-here', answers: typed }))).toBeNull()
    const imported = { path: { values: ['import'], at: 2 } }
    const steps: GoogleSetupRun['steps'] = { client: { status: 'skipped', at: 2 } }
    expect(googleSetupWaitingCard(run({ mode: 'unchosen', answers: imported, steps }))).toEqual({
      ...ref,
      card: 'connect'
    })
  })

  it("picks nothing while the setup isn't waiting on the person", () => {
    const steps: GoogleSetupRun['steps'] = { client: { status: 'active', at: 4 } }
    expect(googleSetupWaitingCard(run({ mode: 'do-it-for-me', steps }))).toBeNull()
    expect(googleSetupWaitingCard(run({ state: 'failed', steps, keyMissed }))).toBeNull()
  })
})

describe('writing the waiting card again', () => {
  let dir: string
  let runs: GoogleSetupRuns
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-cards-'))
    runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    state.runs = runs
    state.writeConfirmed = vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const current = (botId: string): GoogleSetupRun => {
    const found = runs.get(botId)
    if (!found) {
      throw new Error('no run')
    }
    return found
  }

  it('stamps no copy when there is no chat to write it in', async () => {
    const started = runs.apply('bot-no-chat', 'owner', { action: 'start', mode: 'unchosen' })
    await expect(rewriteGoogleSetupWaitingCard(undefined, started)).resolves.toBe(false)
    expect(current('bot-no-chat')).toEqual(started)
  })

  it('keeps the existing card active and retryable when writing the replacement fails, then stamps and deduplicates once delivery succeeds', async () => {
    const started = runs.apply('bot-retry', 'owner', { action: 'start', mode: 'unchosen' })
    runs.apply('bot-retry', 'owner', { action: 'answer', card: 'path', values: ['import'] })
    runs.stampCards('bot-retry', [{ botId: 'bot-retry', runId: started.id, card: 'connect' }])
    const before = current('bot-retry')
    expect(before.cardCopies?.connect).toBe(0)

    state.writeConfirmed.mockResolvedValueOnce(false)
    await expect(rewriteGoogleSetupWaitingCard('chat-1', before)).resolves.toBe(false)
    expect(current('bot-retry')).toEqual(before)
    expect(state.writeConfirmed).toHaveBeenCalledTimes(1)
    expect(state.writeConfirmed.mock.calls[0]?.[1]).toMatchObject({
      googleSetup: { card: 'connect', copy: 1 }
    })

    state.writeConfirmed.mockResolvedValueOnce(true)
    await expect(rewriteGoogleSetupWaitingCard('chat-1', before)).resolves.toBe(true)
    const after = current('bot-retry')
    expect(after.cardCopies?.connect).toBe(1)
    expect(after.revision).toBe(before.revision + 1)

    await expect(rewriteGoogleSetupWaitingCard('chat-1', after)).resolves.toBe(false)
    expect(state.writeConfirmed).toHaveBeenCalledTimes(2)
  })

  it('coalesces overlapping rewrites across metadata updates and preserves concurrent metadata', async () => {
    const started = runs.apply('bot-meta', 'owner', { action: 'start', mode: 'unchosen' })
    runs.apply('bot-meta', 'owner', { action: 'answer', card: 'path', values: ['import'] })
    runs.stampCards('bot-meta', [{ botId: 'bot-meta', runId: started.id, card: 'connect' }])
    const before = current('bot-meta')

    const pending = Promise.withResolvers<boolean>()
    state.writeConfirmed.mockImplementationOnce(() => pending.promise)

    const first = rewriteGoogleSetupWaitingCard('chat-1', before)
    const updated = runs.apply('bot-meta', 'bot', { action: 'set', projectId: 'proj-2' })
    const second = rewriteGoogleSetupWaitingCard('chat-1', updated)

    expect(state.writeConfirmed).toHaveBeenCalledTimes(1)
    pending.resolve(true)
    await expect(Promise.all([first, second])).resolves.toEqual([true, true])

    const after = current('bot-meta')
    expect(after.cardCopies?.connect).toBe(1)
    expect(after.projectId).toBe('proj-2')

    await expect(rewriteGoogleSetupWaitingCard('chat-1', after)).resolves.toBe(false)
    expect(state.writeConfirmed).toHaveBeenCalledTimes(1)
  })

  it('does not stamp a cancelled run when an in-flight rewrite finishes', async () => {
    const started = runs.apply('bot-cancel', 'owner', { action: 'start', mode: 'unchosen' })
    runs.apply('bot-cancel', 'owner', { action: 'answer', card: 'path', values: ['import'] })
    runs.stampCards('bot-cancel', [{ botId: 'bot-cancel', runId: started.id, card: 'connect' }])
    const before = current('bot-cancel')

    const pending = Promise.withResolvers<boolean>()
    state.writeConfirmed.mockImplementationOnce(() => pending.promise)

    const rewriting = rewriteGoogleSetupWaitingCard('chat-1', before)
    runs.apply('bot-cancel', 'owner', { action: 'cancel' })
    pending.resolve(true)

    await expect(rewriting).resolves.toBe(false)
    expect(current('bot-cancel').state).toBe('cancelled')
    expect(current('bot-cancel').cardCopies?.connect).toBe(0)
  })
})
