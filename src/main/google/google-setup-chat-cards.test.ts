import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import {
  googleSetupWaitingCard,
  recoverGoogleSetupCards,
  rewriteGoogleSetupWaitingCard,
  writeGoogleSetupCards
} from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted(
  (): {
    runs: GoogleSetupRuns | null
    appended: string[]
    withHost: boolean
  } => ({ runs: null, appended: [], withHost: false })
)
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () =>
    state.withHost
      ? {
          captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
          appendAgentStart: async (dest: { sessionId: string }, line: { messageId: string }) => {
            state.appended.push(`${dest.sessionId}:${line.messageId}`)
            return true
          }
        }
      : null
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
    state.appended = []
    state.withHost = false
  })
  afterEach(async () => {
    await runs.settled()
    rmSync(dir, { recursive: true, force: true })
  })

  const current = (botId: string): GoogleSetupRun => {
    const found = runs.get(botId)
    if (!found) {
      throw new Error('no run')
    }
    return found
  }

  it('keeps the teammate Home on Start over without inheriting a delivery from the old run', async () => {
    const home = { accountId: 'teammate' }
    const old = runs.apply('bot', 'owner', { action: 'start', mode: 'unchosen', home })
    const ref = { botId: 'bot', runId: old.id, card: 'path' as const }
    runs.stampCards('bot', 'old-chat', [ref])
    runs.rememberCardChats([ref], 'old-chat')
    const restarted = runs.apply('bot', 'owner', {
      action: 'answer',
      card: 'step',
      values: ['start-over']
    })
    runs.rememberCardChats([ref], 'late-chat')
    await runs.settled()
    const reloaded = new GoogleSetupRuns(() => join(dir, 'runs.json')).get('bot')
    expect(reloaded?.id).toBe(restarted.id)
    expect(reloaded?.home).toEqual({ accountId: 'teammate' })
    expect(reloaded?.cardChats).toBeUndefined()
  })

  it('keeps the last delivered chooser active across a crash and out-of-order writes', async () => {
    const run = runs.apply('bot', 'owner', { action: 'start', mode: 'unchosen' })
    const ref = { botId: 'bot', runId: run.id, card: 'path' as const }
    const [first] = runs.stampCards('bot', 'original', [ref])
    runs.rememberCardChats([first], 'original')
    const [pending] = runs.stampCards('bot', 'older', [ref])
    await runs.settled()
    const reloaded = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    expect(reloaded.get('bot')?.cardCopies?.path).toBe(0)
    expect(reloaded.get('bot')?.cardChats?.path).toBe('original')

    expect(reloaded.stampCards('bot', 'older', [ref])).toEqual([pending])
    const [latest] = runs.stampCards('bot', 'replacement', [ref])
    runs.rememberCardChats([latest], 'replacement')
    runs.rememberCardChats([pending], 'older')
    expect(current('bot').cardChats?.path).toBe('replacement')
    expect(current('bot').cardCopies?.path).toBe(latest.copy)
  })

  it('recovers a reserved card on the next read after its reservation write fails', async () => {
    state.withHost = true
    const started = runs.apply('bot-retry', 'owner', { action: 'start', mode: 'unchosen' })
    await runs.settled()
    const landedSpy = vi.spyOn(runs, 'landed').mockResolvedValueOnce(false)
    writeGoogleSetupCards('chat-1', null, started)
    await vi.waitFor(() => expect(landedSpy).toHaveBeenCalledTimes(1))
    // Failed reservation must not append the card to the journal.
    expect(state.appended).toEqual([])
    landedSpy.mockRestore()
    // Next read recovers the pending reservation and delivers the card.
    recoverGoogleSetupCards('chat-1', current('bot-retry'))
    await vi.waitFor(() => expect(current('bot-retry').cardChats?.path).toBe('chat-1'))
    expect(state.appended).toEqual([`chat-1:google-setup:${started.id}:path:0`])
  })

  it('confirms a replacement batch in one revision and persists across reload', async () => {
    const started = runs.apply('bot-batch', 'owner', { action: 'start', mode: 'guide-browser' })
    const refs = [
      { botId: 'bot-batch', runId: started.id, card: 'progress' as const },
      { botId: 'bot-batch', runId: started.id, card: 'step' as const, step: 'branding' as const }
    ]
    const initial = runs.stampCards('bot-batch', 'chat-1', refs)
    runs.rememberCardChats(initial, 'chat-1')
    const replaced = runs.stampCards('bot-batch', 'chat-2', refs)
    const revBeforeConfirm = current('bot-batch').revision
    runs.rememberCardChats(replaced, 'chat-2')
    expect(current('bot-batch').revision).toBe(revBeforeConfirm + 1)
    await runs.settled()
    const reloaded = new GoogleSetupRuns(() => join(dir, 'runs.json'))
    await reloaded.load()
    expect(reloaded.get('bot-batch')?.cardChats).toEqual({
      progress: 'chat-2',
      'step:branding': 'chat-2'
    })
    expect(reloaded.get('bot-batch')?.cardCopies).toEqual({
      progress: replaced[0].copy,
      'step:branding': replaced[1].copy
    })
    expect(reloaded.get('bot-batch')?.cardWrites).toEqual({})
  })

  it('stamps no copy when there is no chat to write it in', () => {
    const started = runs.apply('bot-no-chat', 'owner', { action: 'start', mode: 'unchosen' })
    rewriteGoogleSetupWaitingCard(undefined, started)
    expect(current('bot-no-chat')).toEqual(started)
  })
})
