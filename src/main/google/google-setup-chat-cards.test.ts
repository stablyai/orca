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

  it('keeps an unsupported setup intact when another bot starts', async () => {
    const file = join(dir, 'runs.json')
    const future = JSON.stringify({ ...run(), state: 'future', extra: ['new'] }, null, 2)
    writeFileSync(file, `{"runs":{"bot-1":${future}}}`)

    runs.apply('bot-2', 'owner', { action: 'start', mode: 'unchosen' })
    await runs.requireSaved('bot-2')
    await expect(runs.forget('bot-1')).rejects.toThrow(/repair/)

    expect(readFileSync(file, 'utf8')).toContain(future)
    expect(new GoogleSetupRuns(() => file).get('bot-2')).toMatchObject({
      state: 'running',
      mode: 'unchosen'
    })
  })

  it('persists removals through a failed write and keeps unfamiliar neighbors intact', async () => {
    const file = join(dir, 'runs.json')
    const other = run({ id: 'run-2', botId: 'bot-2' })
    const kept = '{"botId":"bot-4","browserPageId":"page-4","future":9007199254740993}'
    writeFileSync(
      file,
      `{"runs":{"bot-1":${JSON.stringify(run())},"bot-2":${JSON.stringify(other)},
        "bot-3":{"botId":"bot-3","browserPageId":"page-3","state":"future"},"bot-4":${kept}}}`
    )
    let target = file
    const profile = new GoogleSetupRuns(() => {
      const next = target
      target = file
      return next
    })
    await profile.load()
    try {
      const removing = profile.forget('bot-1')
      target = join(file, 'blocked')
      await removing
      await profile.forget('bot-3')
      const restarted = new GoogleSetupRuns(() => file)
      await restarted.load()
      expect(restarted.list()).toEqual([other])
      expect(restarted.unsupportedPages()).toEqual([{ botId: 'bot-4', browserPageId: 'page-4' }])
      expect(readFileSync(file, 'utf8')).toContain(kept)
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
