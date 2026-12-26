import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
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

  it('preserves a large profile when a read fails before deleting one bot', async () => {
    const file = join(dir, 'runs.json')
    const note = `${'x'.repeat(280)}“☁”`
    const rows = Array.from({ length: 250 }, (_, index) => {
      const botId = `bot-${index}`
      const home = { accountId: `owner-${index}` }
      return [
        botId,
        {
          ...run({ botId, home, steps: { client: { status: 'needs-user', note } } }),
          ...(index === 249 ? { services: ['calendar'], gmailReadOnly: true } : {})
        }
      ]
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
    expect(restarted.get('bot-249')?.services).toEqual(['gmail-readonly', 'calendar'])
  })

  it('keeps every bot’s setup readable across a rollback after choosing read-only Gmail', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    runs.apply('reader', 'owner', { action: 'start' })
    runs.apply('reader', 'owner', {
      action: 'answer',
      card: 'services',
      values: ['gmail-readonly', 'calendar']
    })
    runs.apply('other', 'owner', { action: 'start' })
    await runs.settled()

    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved.runs.reader.services).toEqual(['calendar'])
    expect(saved.runs.reader.gmailReadOnly).toBe(true)
    expect(saved.runs.reader.answers.services.values).toEqual(['gmail-readonly', 'calendar'])
    expect(saved.runs.other.botId).toBe('other')

    delete saved.runs.reader.gmailReadOnly
    writeFileSync(file, JSON.stringify(saved))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    expect(recovered.get('reader')?.services).toEqual(['gmail-readonly', 'calendar'])
    expect(recovered.get('other')?.botId).toBe('other')
    recovered.apply('reader', 'owner', { action: 'set', services: ['calendar'] })
    await recovered.settled()
    const restarted = new GoogleSetupRuns(() => file)
    await restarted.load()
    expect(restarted.get('reader')?.services).toEqual(['calendar'])
  })

  it('keeps a removed read-only choice removed through an older-host rewrite', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    runs.apply('reader', 'owner', { action: 'start' })
    runs.apply('reader', 'owner', {
      action: 'answer',
      card: 'services',
      values: ['gmail-readonly', 'calendar']
    })
    const changed = runs.apply('reader', 'bot', { action: 'set', services: ['calendar'] })
    expect(changed.answers.services?.values).toEqual(['gmail-readonly', 'calendar'])
    await runs.settled()
    const modern = new GoogleSetupRuns(() => file)
    await modern.load()
    expect(modern.get('reader')?.answers.services?.values).toEqual(['gmail-readonly', 'calendar'])
    const previousFormat = JSON.parse(readFileSync(file, 'utf8'))
    previousFormat.runs.reader.answers.services.values = ['gmail-readonly', 'calendar']
    writeFileSync(file, JSON.stringify(previousFormat))
    const migrated = new GoogleSetupRuns(() => file)
    await migrated.load()
    migrated.apply('reader', 'bot', { action: 'set', services: ['calendar'] })
    await migrated.settled()
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    delete saved.runs.reader.gmailReadOnly
    writeFileSync(file, JSON.stringify(saved))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    expect(recovered.get('reader')?.services).toEqual(['calendar'])
  })

  it('recovers a normalized read-only answer after an older-host rewrite', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    runs.apply('reader', 'owner', { action: 'start' })
    runs.apply('reader', 'owner', {
      action: 'answer',
      card: 'services',
      values: ['gmail-readonly', 'calendar', 'calendar', 'unrecognized']
    })
    await runs.settled()
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    delete saved.runs.reader.gmailReadOnly
    writeFileSync(file, JSON.stringify(saved))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    expect(recovered.get('reader')?.services).toEqual(['gmail-readonly', 'calendar'])
  })

  it('rechecks a completion saved by an older host without read-only Gmail', async () => {
    const file = join(dir, 'runs.json')
    const reader = run({
      botId: 'reader',
      state: 'done',
      services: ['calendar'],
      answers: { services: { values: ['gmail-readonly', 'calendar'], at: 2 } },
      steps: { client: { status: 'done' }, connect: { status: 'done' } },
      cardCopies: { connect: 2, progress: 1 },
      cardChats: { connect: 'home', progress: 'home' },
      cardWrites: { connected: { chat: 'home', copy: 0 } },
      revision: 8
    })
    writeFileSync(file, JSON.stringify({ runs: { reader } }))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    expect(recovered.get('reader')).toMatchObject({
      state: 'running',
      services: ['gmail-readonly', 'calendar'],
      steps: { client: { status: 'done' } },
      revision: 9
    })
    expect(recovered.get('reader')?.steps.connect).toBeUndefined()
    expect(recovered.get('reader')?.cardWrites?.connected).toBeUndefined()
    expect(recovered.get('reader')?.cardChats).toEqual({ progress: 'home' })
    state.runs = recovered
    recoverGoogleSetupCards('home', recovered.get('reader'))
    await recovered.settled()
    expect(recovered.get('reader')?.cardChats).toEqual({ connect: 'home', progress: 'home' })
  })

  it('does not overwrite setup history when its saved format is incompatible', async () => {
    const file = join(dir, 'runs.json')
    const text = JSON.stringify({
      runs: { other: run(), newer: { ...run(), services: ['future'] } }
    })
    writeFileSync(file, text)
    const incompatible = new GoogleSetupRuns(() => file)
    await expect(incompatible.load()).rejects.toThrow()
    expect(() => incompatible.apply('reader', 'owner', { action: 'start' })).toThrow()
    await incompatible.settled()
    expect(readFileSync(file, 'utf8')).toBe(text)
  })
})
