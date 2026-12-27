import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleSetupRunSchema, type GoogleSetupRun } from '#shared/google/google-setup-run'
import { confirmGoogleSetupCards, reserveGoogleSetupCards } from './google-setup-card-delivery'
import { recoverGoogleSetupCards, writeGoogleSetupCards } from './google-setup-chat-cards'
import { GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE } from './google-setup-rules'
import { GoogleSetupRuns } from './google-setup-runs'

const state = vi.hoisted((): { runs: GoogleSetupRuns | null; fail: boolean } => ({
  runs: null,
  fail: false
}))
vi.mock('./google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    captureAgentStartDestination: async (sessionId: string) => ({ sessionId }),
    appendAgentStart: async () => !state.fail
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
    state.fail = false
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

  it('does not restore read-only Gmail after an older host changes the service choice', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    for (const bot of ['running', 'connected']) {
      runs.apply(bot, 'owner', { action: 'start' })
      runs.apply(bot, 'owner', {
        action: 'answer',
        card: 'services',
        values: ['gmail-readonly', 'calendar']
      })
    }
    runs.apply('connected', 'owner', { action: 'step', step: 'connect', status: 'done' })
    await runs.settled()
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    delete saved.runs.running.gmailReadOnly
    delete saved.runs.connected.gmailReadOnly

    const unchanged = new GoogleSetupRuns(() => file)
    writeFileSync(file, JSON.stringify(saved))
    await unchanged.load()
    expect(unchanged.get('running')?.services).toEqual(['gmail-readonly', 'calendar'])

    const changed = structuredClone(saved)
    changed.runs.running.services = ['calendar']
    changed.runs.running.revision += 1
    changed.runs.connected.services = ['calendar']
    changed.runs.connected.revision += 1
    writeFileSync(file, JSON.stringify(changed))
    const afterSet = new GoogleSetupRuns(() => file)
    await afterSet.load()
    expect(afterSet.get('running')?.services).toEqual(['calendar'])
    expect(afterSet.get('connected')?.services).toEqual(['calendar'])

    changed.runs.running.steps.connect = { status: 'done' }
    changed.runs.running.state = 'done'
    changed.runs.running.cardCopies.connected = 0
    changed.runs.running.revision += 3
    writeFileSync(file, JSON.stringify(changed))
    const afterSetAndCompletion = new GoogleSetupRuns(() => file)
    await afterSetAndCompletion.load()
    expect(afterSetAndCompletion.get('running')?.services).toEqual(['calendar'])
    expect(afterSetAndCompletion.get('running')?.state).toBe('done')

    saved.runs.running.steps.connect = { status: 'done' }
    saved.runs.running.state = 'done'
    saved.runs.running.cardCopies.connected = 0
    saved.runs.running.revision += 3
    writeFileSync(file, JSON.stringify(saved))
    const completed = new GoogleSetupRuns(() => file)
    await completed.load()
    expect(completed.get('running')?.services).toEqual(['gmail-readonly', 'calendar'])
    expect(completed.get('running')?.state).toBe('running')
  })

  it('keeps read-only Gmail through an older host replacing two cards in one delivery', async () => {
    const file = join(dir, 'runs.json')
    const { id } = runs.apply('reader', 'owner', { action: 'start' })
    runs.apply('reader', 'bot', { action: 'set', services: ['gmail-readonly', 'calendar'] })
    const refs = (['progress', 'connect'] as const).map((card) => ({
      botId: 'reader',
      runId: id,
      card
    }))
    runs.rememberCardChats(runs.stampCards('reader', 'first', refs), 'first')
    await runs.settled()

    // The old reader drops the top-level marker and keeps the card metadata.
    const legacy = GoogleSetupRunSchema.parse(JSON.parse(readFileSync(file, 'utf8')).runs.reader)
    const { next, cards } = reserveGoogleSetupCards(legacy, 'second', refs)
    const delivered = confirmGoogleSetupCards(next, 'second', cards)!
    const reload = (reader: GoogleSetupRun) => {
      writeFileSync(file, JSON.stringify({ runs: { reader } }))
      return new GoogleSetupRuns(() => file).get('reader')?.services
    }
    expect(reload(next)).toEqual(['gmail-readonly', 'calendar'])
    expect(reload(delivered)).toEqual(['gmail-readonly', 'calendar'])
    expect(reload({ ...delivered, revision: delivered.revision + 1 })).toEqual(['calendar'])
  })

  it('preserves read-only Gmail through older-host progress and page saves', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    for (const bot of [
      'completion',
      'all-cards',
      'all-cards-extra',
      'batch',
      'batch-extra',
      'page',
      'progress',
      'extra',
      'existing',
      'prior',
      'stale',
      'false'
    ]) {
      runs.apply(bot, 'owner', { action: 'start' })
      if (bot === 'batch' || bot === 'batch-extra') {
        runs.apply(bot, 'owner', {
          action: 'answer',
          card: 'services',
          values: ['gmail-readonly', 'calendar']
        })
      } else {
        runs.apply(bot, 'bot', { action: 'set', services: ['gmail-readonly', 'calendar'] })
      }
    }
    runs.apply('existing', 'bot', { action: 'set', browserPageId: 'old-page' })
    runs.apply('existing', 'owner', { action: 'step', step: 'client', status: 'active' })
    const prior = current('prior')
    runs.stampCards('prior', 'home', [{ botId: 'prior', runId: prior.id, card: 'progress' }])
    await runs.settled()
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    for (const bot of Object.keys(saved.runs)) {
      delete saved.runs[bot].gmailReadOnly
    }

    const completion = saved.runs.completion
    completion.steps.client = { status: 'done' }
    completion.steps.connect = { status: 'done' }
    completion.state = 'done'
    completion.cardCopies.connected = 0
    completion.revision += 4
    for (const bot of ['all-cards', 'all-cards-extra']) {
      const run = saved.runs[bot]
      run.cardCopies.progress = 0
      run.steps.client = { status: 'done' }
      run.cardCopies.connect = 0
      run.steps.connect = { status: 'done' }
      run.state = 'done'
      run.cardCopies.connected = 0
      run.revision += bot === 'all-cards' ? 6 : 7
    }
    for (const bot of ['batch', 'batch-extra']) {
      saved.runs[bot].steps.branding = {
        status: 'done',
        at: 123,
        note: GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE
      }
      saved.runs[bot].steps.connect = {
        status: 'done',
        at: 123,
        note: GOOGLE_SETUP_FINISHED_OUTSIDE_NOTE
      }
      saved.runs[bot].revision += bot === 'batch' ? 1 : 2
    }
    saved.runs.page.browserPageId = 'new-page'
    saved.runs.page.revision += 1
    saved.runs.progress.cardCopies.progress = 0
    saved.runs.progress.revision += 1
    saved.runs.extra.cardCopies.progress = 0
    saved.runs.extra.revision += 2
    saved.runs.existing.browserPageId = 'replacement-page'
    saved.runs.existing.steps.client = { status: 'done' }
    saved.runs.existing.revision += 2
    saved.runs.prior.revision += 1
    saved.runs.stale.id = 'another-run'
    saved.runs.false.gmailReadOnly = false

    writeFileSync(file, JSON.stringify(saved))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    for (const bot of ['completion', 'all-cards', 'batch', 'page', 'progress', 'existing']) {
      expect(recovered.get(bot)?.services).toEqual(['gmail-readonly', 'calendar'])
    }
    expect(recovered.get('completion')?.state).toBe('running')
    expect(recovered.get('completion')?.steps.connect).toBeUndefined()
    expect(recovered.get('all-cards-extra')?.services).toEqual(['calendar'])
    expect(recovered.get('batch-extra')?.services).toEqual(['calendar'])
    expect(recovered.get('extra')?.services).toEqual(['calendar'])
    expect(recovered.get('prior')?.services).toEqual(['calendar'])
    expect(recovered.get('stale')?.services).toEqual(['calendar'])
    expect(recovered.get('false')?.services).toEqual(['calendar'])
  })

  it('recovers CLI read-only choices after an older host finishes setup', async () => {
    const file = join(dir, 'runs.json')
    await runs.load()
    for (const bot of ['without-answer', 'previous-answer']) {
      runs.apply(bot, 'owner', { action: 'start' })
      if (bot === 'previous-answer') {
        runs.apply(bot, 'owner', { action: 'answer', card: 'services', values: ['files'] })
      }
      runs.apply(bot, 'bot', { action: 'set', services: ['gmail-readonly', 'calendar'] })
    }
    await runs.settled()
    const modern = new GoogleSetupRuns(() => file)
    await modern.load()
    expect(modern.get('without-answer')?.answers.services).toBeUndefined()
    expect(modern.get('previous-answer')?.answers.services?.values).toEqual(['files'])
    expect(modern.get('previous-answer')?.services).toEqual(['gmail-readonly', 'calendar'])

    const saved = JSON.parse(readFileSync(file, 'utf8'))
    const completed = structuredClone(saved)
    completed.runs['previous-answer'].state = 'done'
    completed.runs['previous-answer'].steps.connect = { status: 'done' }
    writeFileSync(file, JSON.stringify(completed))
    const completedModern = new GoogleSetupRuns(() => file)
    await completedModern.load()
    expect(completedModern.get('previous-answer')?.state).toBe('done')
    expect(completedModern.get('previous-answer')?.answers.services?.values).toEqual(['files'])
    for (const bot of ['without-answer', 'previous-answer']) {
      delete saved.runs[bot].gmailReadOnly
      saved.runs[bot].state = 'done'
      saved.runs[bot].steps.connect = { status: 'done' }
    }
    writeFileSync(file, JSON.stringify(saved))
    const recovered = new GoogleSetupRuns(() => file)
    await recovered.load()
    for (const bot of ['without-answer', 'previous-answer']) {
      expect(recovered.get(bot)?.services).toEqual(['gmail-readonly', 'calendar'])
      expect(recovered.get(bot)?.state).toBe('running')
      expect(recovered.get(bot)?.steps.connect).toBeUndefined()
      expect(Object.keys(recovered.get(bot)?.cardCopies ?? {})).not.toContainEqual(
        expect.stringMatching(/^services:gmail-readonly:/)
      )
    }
    expect(recovered.get('without-answer')?.answers.services).toBeUndefined()
    expect(recovered.get('previous-answer')?.answers.services?.values).toEqual(['files'])

    saved.runs['without-answer'].services = ['files']
    saved.runs['previous-answer'].answers.services = { values: ['calendar'], at: 123 }
    writeFileSync(file, JSON.stringify(saved))
    const changed = new GoogleSetupRuns(() => file)
    await changed.load()
    expect(changed.get('without-answer')?.services).toEqual(['files'])
    expect(changed.get('previous-answer')?.services).toEqual(['calendar'])
    expect(changed.get('previous-answer')?.state).toBe('done')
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

  it('retries an unconfirmed recovered Connect card on a later read', async () => {
    const file = join(dir, 'runs.json')
    writeFileSync(
      file,
      JSON.stringify({
        runs: {
          reader: run({
            botId: 'reader',
            services: ['calendar'],
            answers: { services: { values: ['gmail-readonly', 'calendar'], at: 2 } },
            state: 'done',
            steps: { client: { status: 'done' }, connect: { status: 'done' } }
          })
        }
      })
    )
    await runs.load()
    state.fail = true
    recoverGoogleSetupCards('home', current('reader'))
    await runs.settled()
    expect(current('reader').cardWrites?.connect).toEqual({ chat: 'home', copy: 0 })
    state.fail = false
    recoverGoogleSetupCards('home', current('reader'))
    recoverGoogleSetupCards('home', current('reader'))
    await runs.settled()
    expect(current('reader').cardWrites?.connect).toBeUndefined()
    expect(current('reader').cardChats?.connect).toBe('home')
    expect(current('reader').cardCopies?.connect).toBe(0)
    const confirmed = current('reader')
    recoverGoogleSetupCards('home', confirmed)
    await runs.settled()
    expect(current('reader')).toEqual(confirmed)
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
