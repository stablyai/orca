import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { googleSetupWaitingCard, rewriteGoogleSetupWaitingCard } from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted((): { runs: GoogleSetupRuns | null } => ({ runs: null }))
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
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
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const current = (botId: string): GoogleSetupRun => {
    const found = runs.get(botId)
    if (!found) {
      throw new Error('no run')
    }
    return found
  }

  it('keeps the teammate Home on Start over without inheriting a delivery from the old run', () => {
    const home = { accountId: 'teammate' }
    const old = runs.apply('bot', 'owner', { action: 'start', mode: 'unchosen', home })
    const ref = { botId: 'bot', runId: old.id, card: 'path' as const }
    runs.stampCards('bot', 'old-chat', [ref])
    runs.rememberCardChat(ref, 'old-chat')
    const restarted = runs.apply('bot', 'owner', {
      action: 'answer',
      card: 'step',
      values: ['start-over']
    })
    runs.rememberCardChat(ref, 'late-chat')
    const reloaded = new GoogleSetupRuns(() => join(dir, 'runs.json')).get('bot')
    expect(reloaded?.id).toBe(restarted.id)
    expect(reloaded?.home).toEqual({ accountId: 'teammate' })
    expect(reloaded?.cardChats).toBeUndefined()
  })

  it('keeps the last delivered chooser active across a crash and out-of-order writes', () => {
    const run = runs.apply('bot', 'owner', { action: 'start', mode: 'unchosen' })
    const ref = { botId: 'bot', runId: run.id, card: 'path' as const }
    const [first] = runs.stampCards('bot', 'original', [ref])
    runs.rememberCardChat(first, 'original')
    const [pending] = runs.stampCards('bot', 'older', [ref])
    const reloaded = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    expect(reloaded.get('bot')?.cardCopies?.path).toBe(0)
    expect(reloaded.get('bot')?.cardChats?.path).toBe('original')

    expect(reloaded.stampCards('bot', 'older', [ref])).toEqual([pending])
    const [latest] = runs.stampCards('bot', 'replacement', [ref])
    runs.rememberCardChat(latest, 'replacement')
    runs.rememberCardChat(pending, 'older')
    expect(current('bot').cardChats?.path).toBe('replacement')
    expect(current('bot').cardCopies?.path).toBe(latest.copy)
  })

  it('stamps no copy when there is no chat to write it in', () => {
    const started = runs.apply('bot-no-chat', 'owner', { action: 'start', mode: 'unchosen' })
    rewriteGoogleSetupWaitingCard(undefined, started)
    expect(current('bot-no-chat')).toEqual(started)
  })
})
