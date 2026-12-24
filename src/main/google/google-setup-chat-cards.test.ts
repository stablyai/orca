import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { googleSetupWaitingCard } from '../../shared/google/google-setup-waiting-card'
import { recoverGoogleSetupCards, writeGoogleSetupCards } from './google-setup-chat-cards'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted((): { runs: GoogleSetupRuns | null } => ({ runs: null }))
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart: async () => true
  })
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
    await reloaded.settled()
    const [latest] = runs.stampCards('bot', 'replacement', [ref])
    runs.rememberCardChats([latest], 'replacement')
    runs.rememberCardChats([pending], 'older')
    expect(current('bot').cardChats?.path).toBe('replacement')
    expect(current('bot').cardCopies?.path).toBe(latest.copy)
  })

  it('recovers an earlier failed reservation after a later batch lands in the same Home', async () => {
    const file = join(dir, 'runs.json')
    let target = file
    runs = new GoogleSetupRuns(() => target)
    state.runs = runs
    await runs.load()
    const id = 'bot-retry'
    runs.apply(id, 'owner', { action: 'start', mode: 'unchosen' })
    const path = runs.apply(id, 'owner', { action: 'answer', card: 'path', values: ['guide-here'] })
    const next = runs.apply(id, 'owner', { action: 'answer', card: 'services', values: ['gmail'] })

    await runs.requireSaved()
    target = join(file, 'blocked')
    writeGoogleSetupCards('home', path, next)
    const failed = runs.requireSaved()
    target = file
    const step = runs.apply(id, 'bot', { action: 'need-user', step: 'branding', note: 'Check.' })
    writeGoogleSetupCards('home', next, step)
    await expect(failed).rejects.toThrow()
    await runs.settled()
    expect(current(id).cardWrites).toEqual({ progress: { chat: 'home', copy: 0 } })
    expect(current(id).cardChats).toEqual({ 'step:branding': 'home' })

    recoverGoogleSetupCards('home', current(id))
    await runs.settled()
    const saved = new GoogleSetupRuns(() => file).get(id)
    expect(saved?.cardChats).toEqual({ progress: 'home', 'step:branding': 'home' })
    expect(saved?.cardWrites).toEqual({})
  })

  it('keeps an unsupported setup intact when another bot starts', async () => {
    const file = join(dir, 'runs.json')
    const saved = JSON.stringify({ runs: { 'bot-1': { ...run(), state: 'future' } } })
    writeFileSync(file, saved)

    expect(() => runs.apply('bot-2', 'owner', { action: 'start', mode: 'unchosen' })).toThrow()
    await runs.settled()
    expect(readFileSync(file, 'utf8')).toBe(saved)
  })

  it('persists a bot removal through one failed write and leaves its neighbor intact', async () => {
    const file = join(dir, 'runs.json')
    const other = run({ id: 'run-2', botId: 'bot-2' })
    writeFileSync(file, JSON.stringify({ runs: { 'bot-1': run(), 'bot-2': other } }))
    let target = file
    const profile = new GoogleSetupRuns(() => {
      const next = target
      target = file
      return next
    })
    await profile.load()
    target = join(file, 'blocked')
    try {
      await profile.forget('bot-1')
      const restarted = new GoogleSetupRuns(() => file)
      await restarted.load()
      expect(restarted.list()).toEqual([other])
    } finally {
      await profile.settled()
    }
  })

  it('preserves a large profile when a read fails before deleting one bot', async () => {
    const file = join(dir, 'runs.json')
    const note = `${'x'.repeat(280)}“☁”`
    const rows = Array.from({ length: 250 }, (_, index) => {
      const botId = `bot-${index}`
      const home = { accountId: `owner-${index}` }
      return [botId, run({ botId, home, steps: { client: { status: 'needs-user', note } } })]
    })
    writeFileSync(file, JSON.stringify({ runs: Object.fromEntries(rows) }))
    let target = dir
    const recovering = new GoogleSetupRuns(() => target)
    await expect(recovering.forget('bot-15')).rejects.toThrow()
    target = file
    await recovering.load()
    await recovering.settled()
    const restarted = new GoogleSetupRuns(() => file)
    await restarted.load()
    expect(restarted.list()).toHaveLength(249)
    expect(restarted.get('bot-15')).toBeNull()
    expect(restarted.get('bot-249')?.home).toEqual({ accountId: 'owner-249' })
    expect(restarted.get('bot-249')?.steps.client?.note).toBe(note)
  })
})
