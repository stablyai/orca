import { SETUP_HOME_NOT_YOURS } from './bots-setup-home'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleSetupRuns } from '../../../google/google-setup-runs'
import { googleSetupKeyBlocker } from '../../../../shared/google/google-setup-blocker'
import {
  googleSetupChoiceLocked,
  googleSetupConnectOpen,
  googleSetupShownStepStatus,
  googleSetupStepCardView,
  googleSetupTakesImportPath
} from '../../../../shared/google/google-setup-card-view'
import type { GoogleClientView } from '../../../../shared/google/google-client-config'
import type { GoogleAccountView } from '../../../../shared/google/google-connect-types'
import type { RpcContext } from '../core'
import type { GoogleSetupRun } from '../../../../shared/google/google-setup-run'
import type * as ChatCards from '../../../google/google-setup-chat-cards'

const state = vi.hoisted(
  (): {
    runs: GoogleSetupRuns | null
    offers: number
    shown: boolean
    lines: string[]
    homes: unknown[]
    accounts: GoogleAccountView[]
    cards: string[]
    rewritten: string[]
    onRewrite: (() => void | Promise<void>) | null
    duringCheck: (() => void) | null
  } => ({
    runs: null,
    offers: 0,
    shown: true,
    lines: [],
    homes: [],
    accounts: [],
    cards: [],
    rewritten: [],
    onRewrite: null,
    duringCheck: null
  })
)
const BOT = { id: 'bot-1', name: 'Ada', google: true, chatSessionId: 'chat-1' }
const OLD_CLIENT: GoogleClientView = {
  clientId: 'old',
  projectId: 'home',
  source: 'imported',
  savedAt: 1
}

vi.mock('../../../google/google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../../../google/google-connect-slot', () => ({
  resolveGoogleConnect: async () => ({
    client: async () => OLD_CLIENT,
    accounts: async () => state.accounts,
    checkAccounts: async () => state.accounts,
    checkClient: async () => null,
    clientCheck: async () => {
      state.duringCheck?.()
      return null
    }
  })
}))
vi.mock('../../../bots/bot-of-caller', () => ({
  BOT_TOKEN_ENDED: 'ended',
  botOfToken: (_runtime: unknown, token?: string) =>
    token ? { kind: 'bot', bot: BOT } : { kind: 'owner' }
}))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === BOT.chatSessionId ? BOT : null
}))
vi.mock('../../../google/google-card-reach', () => ({ noWindowAnswersGoogleCards: () => false }))
vi.mock('../../../google/google-setup-chat-cards', async (importOriginal) => {
  const real = await importOriginal<typeof ChatCards>()
  return {
    ...real,
    // The cards a change calls for, without a chat to write them in.
    writeGoogleSetupCards: (...[, prev, next]: Parameters<typeof real.writeGoogleSetupCards>) => {
      const due = real.googleSetupCardsDue(prev, next)
      state.cards.push(...due.map((ref) => ref.card))
      return due
    },
    rewriteGoogleSetupWaitingCard: async (
      ...[, run]: Parameters<typeof real.rewriteGoogleSetupWaitingCard>
    ) => {
      const card = real.googleSetupWaitingCard(run)
      state.rewritten.push(card?.card ?? 'none')
      await state.onRewrite?.()
      return true
    }
  }
})
vi.mock('../../../bots/bot-chat-session', () => ({
  runtimeBotChats: () => ({
    sendToChat: async (_botId: string, of: unknown, line: string) => {
      state.lines.push(line)
      state.homes.push(of)
      return { sessionId: BOT.chatSessionId }
    }
  })
}))
vi.mock('./bots-connector-offer', () => ({
  offerConnectorCard: async (...args: [unknown, unknown, unknown, unknown, string]) => {
    state.offers += 1
    return {
      shown: state.shown,
      message: state.shown ? `${args[4]} (with note)` : 'No card was shown.'
    }
  }
}))

const { GOOGLE_SETUP_METHODS } = await import('./bots-google-setup')
const [read, write, answer, start] = GOOGLE_SETUP_METHODS
if (
  read.name !== 'bots.googleSetup.read' ||
  write.name !== 'bots.googleSetup.write' ||
  answer.name !== 'bots.googleSetup.answer' ||
  start.name !== 'bots.googleSetup.start'
) {
  throw new Error('bots.googleSetup.read, write, answer or start moved')
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the write handler reads only bots and lookAround here.
const context = {
  runtime: {
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => [BOT] },
    lookAround: { botOfLook: () => null }
  }
} as unknown as RpcContext

let dir: string
let runs: GoogleSetupRuns
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-start-'))
  runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
  state.runs = runs
  state.offers = 0
  state.shown = true
  state.lines = []
  state.homes = []
  state.duringCheck = null
  state.accounts = []
  state.cards = []
  state.rewritten = []
  state.onRewrite = null
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('bots.googleSetup.write start with an app already here', () => {
  it('shows the Connect card without --new-app', async () => {
    const result = await write.handler(
      { botToken: 't', callerSessionId: BOT.chatSessionId, change: { action: 'start' } },
      context
    )
    expect(result).toMatchObject({ routed: 'offer' })
    // The card's answer, with any thread note, not the bare ask.
    expect(result).toMatchObject({ message: expect.stringMatching(/\(with note\)$/) })
    expect(state.offers).toBe(1)
    expect(runs.get(BOT.id)).toBeNull()
  })

  it('fails rather than routing to a card that was not written', async () => {
    state.shown = false
    await expect(
      write.handler(
        { botToken: 't', callerSessionId: BOT.chatSessionId, change: { action: 'start' } },
        context
      )
    ).rejects.toThrow('No card was shown.')
    expect(runs.get(BOT.id)).toBeNull()
  })

  it('starts a new-app run with --new-app, and the old key is not its key', async () => {
    const result = await write.handler(
      {
        botToken: 't',
        callerSessionId: BOT.chatSessionId,
        change: { action: 'start', newApp: true }
      },
      context
    )
    expect(state.offers).toBe(0)
    const run = runs.get(BOT.id)
    if (!run) {
      throw new Error('no run')
    }
    expect(result).toMatchObject({ run: { id: run.id, state: 'running', newApp: true } })
    expect(googleSetupKeyBlocker(run, { client: OLD_CLIENT, accounts: [] })).toMatchObject({
      kind: 'no-key'
    })
  })

  it('keeps a running setup as is with --new-app, only marking it', async () => {
    runs.apply(BOT.id, 'owner', { action: 'start' })
    const answered = runs.apply(BOT.id, 'owner', {
      action: 'answer',
      card: 'path',
      values: ['do-it-for-me']
    })
    await write.handler(
      {
        botToken: 't',
        callerSessionId: BOT.chatSessionId,
        change: { action: 'start', newApp: true }
      },
      context
    )
    expect(runs.get(BOT.id)).toMatchObject({
      id: answered.id,
      mode: answered.mode,
      answers: answered.answers,
      startedAt: answered.startedAt,
      newApp: true
    })
  })
})

describe('bots.googleSetup.start from Orca with newApp', () => {
  it('starts a new-app run in the bot chat, and the old key is not its key', async () => {
    const { run } = await start.handler({ botId: BOT.id, from: 'settings', newApp: true }, context)
    expect(run).toMatchObject({ state: 'running', mode: 'unchosen', newApp: true })
    expect(googleSetupKeyBlocker(run, { client: OLD_CLIENT, accounts: [] })).toMatchObject({
      kind: 'no-key'
    })
    expect(state.lines).toEqual([
      'Setup of a new Google app started by your owner (from settings). Run `orca bot google-setup show` and carry on from there.'
    ])
  })

  it('marks a running setup rather than restarting it', async () => {
    runs.apply(BOT.id, 'owner', { action: 'start' })
    const answered = runs.apply(BOT.id, 'owner', {
      action: 'answer',
      card: 'path',
      values: ['do-it-for-me']
    })
    const { run } = await start.handler({ botId: BOT.id, from: 'chat', newApp: true }, context)
    expect(run).toMatchObject({
      id: answered.id,
      mode: answered.mode,
      answers: answered.answers,
      newApp: true
    })
    expect(state.lines).toHaveLength(1)
  })

  it('starts over a running setup that imported the team file', async () => {
    runs.apply(BOT.id, 'owner', { action: 'start' })
    const imported = runs.apply(BOT.id, 'owner', {
      action: 'answer',
      card: 'path',
      values: ['import']
    })
    const { run } = await start.handler({ botId: BOT.id, from: 'settings', newApp: true }, context)
    expect(run.id).not.toBe(imported.id)
    expect(run).toMatchObject({ state: 'running', newApp: true, steps: {}, answers: {} })
  })

  it('returns to a running new-app setup without telling the bot again', async () => {
    const first = await start.handler({ botId: BOT.id, from: 'settings', newApp: true }, context)
    const again = await start.handler({ botId: BOT.id, from: 'settings', newApp: true }, context)
    expect(again.run).toEqual(first.run)
    expect(state.lines).toHaveLength(1)
  })
})

describe('a path the owner has not picked yet', () => {
  it("refuses the bot's Do it for me and puts the path card back at the bottom", async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'answer', card: 'path', values: ['do-it-for-me'] } },
        context
      )
    ).rejects.toThrow(
      "pick it on the Google setup card in the Home Chat where the setup's cards are"
    )
    expect(runs.get(BOT.id)).toMatchObject({ mode: 'unchosen', answers: {} })
    expect(state.rewritten).toEqual(['path'])
  })

  it("refuses the bot's typed import and puts the path card back at the bottom", async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'answer', card: 'path', values: ['import'] } },
        context
      )
    ).rejects.toThrow('Only your owner imports a setup file or stops the setup.')
    expect(state.rewritten).toEqual(['path'])
  })

  it("posts no card for the bot's own mistake", async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'answer', card: 'path', values: ['typo'] } },
        context
      )
    ).rejects.toThrow('Choose do-it-for-me, guide-here or guide-browser.')
    expect(state.rewritten).toEqual([])
  })
})

describe('Stop setup', () => {
  const waitingOnPublish = (): void => {
    runs.apply(BOT.id, 'owner', { action: 'start' })
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['guide-browser'] })
    runs.apply(BOT.id, 'bot', { action: 'need-user', step: 'publish', note: 'Click Publish app.' })
  }

  it('lets the owner stop a run, which locks its step card', async () => {
    waitingOnPublish()
    await write.handler({ botId: BOT.id, change: { action: 'cancel' } }, context)
    const run = runs.get(BOT.id)
    if (!run) {
      throw new Error('no run')
    }
    expect(run.state).toBe('cancelled')
    expect(googleSetupStepCardView(run, 'publish', true)).toMatchObject({
      acts: false,
      ended: true
    })
    expect(googleSetupShownStepStatus(run, 'publish')).toBe('pending')
    // Unanswered choice cards and the sign-in card take no clicks either.
    expect(googleSetupChoiceLocked(run, false, false)).toBe(true)
    expect(googleSetupConnectOpen(run)).toBe(false)
    // A second Stop (a double click) is a no-op, not an error.
    await write.handler({ botId: BOT.id, change: { action: 'cancel' } }, context)
    expect(runs.get(BOT.id)).toEqual(run)
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'step', step: 'client', status: 'active' } },
        context
      )
    ).rejects.toThrow('Your owner stopped this Google setup.')
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'step', step: 'client', status: 'done' } },
        context
      )
    ).rejects.toThrow('Your owner stopped this Google setup.')
  })

  it('leaves a newer run alone when a late Stop names the one it replaced', async () => {
    waitingOnPublish()
    const shown = runs.get(BOT.id)?.id
    await write.handler({ botId: BOT.id, change: { action: 'cancel', runId: shown } }, context)
    const fresh = runs.apply(BOT.id, 'owner', { action: 'start' })
    await write.handler({ botId: BOT.id, change: { action: 'cancel', runId: shown } }, context)
    expect(runs.get(BOT.id)).toEqual(fresh)
  })

  it("refuses a bot's stop", async () => {
    waitingOnPublish()
    await expect(
      write.handler({ botToken: 't', change: { action: 'cancel' } }, context)
    ).rejects.toThrow('Only your owner can stop the setup.')
    expect(runs.get(BOT.id)?.state).toBe('running')
  })

  it('drops an agent write when the owner stops and restarts the run during its checks', async () => {
    waitingOnPublish()
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'client', status: 'active' })
    state.duringCheck = () => {
      state.duringCheck = null
      runs.apply(BOT.id, 'owner', { action: 'cancel' })
      runs.apply(BOT.id, 'owner', { action: 'start' })
    }
    const stopped = runs.get(BOT.id)?.id
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'step', step: 'client', status: 'done' } },
        context
      )
    ).rejects.toThrow()
    const fresh = runs.get(BOT.id)
    expect(fresh?.id).not.toBe(stopped)
    expect(fresh).toMatchObject({ state: 'running', steps: {} })
    expect(fresh?.keyMissed).toBeUndefined()
  })
})

describe('a step handed to the owner that they finished outside its card', () => {
  const account = (state: 'ready' | 'api-disabled'): GoogleAccountView => ({
    email: 'dana@acme.com',
    status: 'connected',
    connectedAt: 5,
    services: [
      { service: 'gmail', state: 'ready' },
      { service: 'calendar', state }
    ]
  })
  // A run saved by an earlier build: publish handed to the owner, who published in Google Cloud and
  // signed in, so only that step's Done holds it.
  const saveStuckRun = (
    steps: GoogleSetupRun['steps'] = {},
    fields: Partial<GoogleSetupRun> = {}
  ) =>
    writeFileSync(
      join(dir, 'runs.json'),
      JSON.stringify({
        runs: {
          [BOT.id]: {
            id: 'run-1',
            botId: BOT.id,
            state: 'running',
            mode: 'guide-browser',
            steps: {
              account: { status: 'done', by: 'user', at: 2 },
              project: { status: 'done', by: 'user', at: 2 },
              apis: { status: 'done', by: 'user', at: 2 },
              branding: { status: 'done', by: 'user', at: 2 },
              links: { status: 'done', by: 'user', at: 2 },
              publish: { status: 'needs-user', at: 3, note: 'Press Publish app.' },
              client: { status: 'done', by: 'user', at: 4 },
              connect: { status: 'done', by: 'user', at: 5 },
              ...steps
            },
            account: 'dana@acme.com',
            services: ['gmail', 'calendar'],
            answers: {},
            startedAt: 1,
            updatedAt: 5,
            revision: 9,
            ...fields
          }
        }
      })
    )

  it('finishes an old stuck run on the next read once every chosen service is ready', async () => {
    saveStuckRun()
    state.accounts = [account('ready')]
    const result = await read.handler({ botId: BOT.id }, context)
    expect(result.blocker).toBeNull()
    expect(runs.get(BOT.id)).toMatchObject({
      state: 'done',
      steps: { publish: { status: 'done', note: expect.stringContaining('outside the card') } }
    })
    expect(runs.get(BOT.id)?.steps.publish?.by).toBeUndefined()
    await read.handler({ botId: BOT.id }, context)
    expect(state.cards).toEqual(['connected'])
  })

  it('records the step but keeps running while another step is left', async () => {
    saveStuckRun({ links: { status: 'active', at: 2 } }, { personStep: 'publish' })
    state.accounts = [account('ready')]
    await read.handler({ botId: BOT.id }, context)
    const run = runs.get(BOT.id)
    expect(run).toMatchObject({ state: 'running', steps: { publish: { status: 'done' } } })
    expect(run?.personStep).toBeUndefined()
    expect(state.cards).toEqual([])
  })

  it('counts a sign-in made outside the Connect card through this setup key', async () => {
    saveStuckRun({ connect: undefined })
    state.accounts = [{ ...account('ready'), app: { clientId: OLD_CLIENT.clientId } }]
    await read.handler({ botId: BOT.id }, context)
    expect(runs.get(BOT.id)).toMatchObject({
      state: 'done',
      steps: { connect: { status: 'done' } }
    })
  })

  it('ignores a sign-in through another app', async () => {
    saveStuckRun({ connect: undefined })
    state.accounts = [{ ...account('ready'), app: { clientId: 'other' } }]
    await read.handler({ botId: BOT.id }, context)
    expect(runs.get(BOT.id)).toMatchObject({
      state: 'running',
      steps: { publish: { status: 'needs-user' } }
    })
    expect(runs.get(BOT.id)?.steps.connect).toBeUndefined()
  })

  it("takes the bot's done and a late Done card answer once Orca finished the run", async () => {
    saveStuckRun()
    state.accounts = [account('ready')]
    await read.handler({ botId: BOT.id }, context)
    const finished = runs.get(BOT.id)
    const result = await write.handler({ botToken: 't', change: { action: 'done' } }, context)
    expect(result).toMatchObject({ run: { state: 'done', revision: finished?.revision } })
    expect(
      runs.apply(BOT.id, 'owner', { action: 'answer', card: 'step', values: ['done', 'connect'] })
    ).toEqual(finished)
    expect(state.cards).toEqual(['connected'])
  })

  it("lets the bot's done finish it", async () => {
    saveStuckRun()
    state.accounts = [account('ready')]
    const result = await write.handler({ botToken: 't', change: { action: 'done' } }, context)
    expect(result).toMatchObject({ run: { state: 'done' }, blocker: null })
  })

  it('keeps waiting on the owner while a chosen service is not ready', async () => {
    saveStuckRun()
    state.accounts = [account('api-disabled')]
    await read.handler({ botId: BOT.id }, context)
    await expect(
      write.handler({ botToken: 't', change: { action: 'done' } }, context)
    ).rejects.toThrow()
    expect(runs.get(BOT.id)).toMatchObject({
      state: 'running',
      steps: { publish: { status: 'needs-user' } }
    })
  })

  it("puts the missed key's recovery at the bottom when the bot marks the owner's key step done", async () => {
    // Guide me in my browser: the key step is the owner's, and this new app's key never reached Orca.
    saveStuckRun(
      {
        publish: { status: 'done', by: 'user', at: 3 },
        client: { status: 'active', at: 4 },
        connect: undefined
      },
      { newApp: true, startedAt: 2 }
    )
    await expect(
      write.handler(
        { botToken: 't', change: { action: 'step', step: 'client', status: 'done' } },
        context
      )
    ).rejects.toThrow('Import a key file')
    expect(runs.get(BOT.id)?.keyMissed).toBeDefined()
    expect(state.rewritten).toEqual(['progress'])
  })

  it('never lets the bot record it', () => {
    saveStuckRun()
    expect(() =>
      runs.apply(BOT.id, 'bot', { action: 'finished-outside', steps: ['publish'] })
    ).toThrow()
  })
})

describe('a teammate’s Google setup', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these fields.
  const teammate = {
    ...context,
    callerScope: { kind: 'bot-share', botId: BOT.id, accountId: 'acct-mate', workspaceTier: true }
  } as unknown as RpcContext

  it('never takes over or changes the owner’s running setup with a start of their own', async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    const owners = runs.get(BOT.id)
    state.homes = []
    for (const change of [
      { action: 'start' as const },
      { action: 'start' as const, newApp: true as const }
    ]) {
      await expect(write.handler({ botId: BOT.id, change }, teammate)).rejects.toThrow(
        SETUP_HOME_NOT_YOURS
      )
    }
    expect(runs.get(BOT.id)).toEqual(owners)
    expect(state.homes).toEqual([])
  })

  it('runs in their own Home Chat, never the owner’s, and the owner’s in his', async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, teammate)
    expect(runs.get(BOT.id)?.home).toEqual({ accountId: 'acct-mate' })
    await answer.handler({ botId: BOT.id, card: 'path', values: ['guide-browser'] }, teammate)
    expect(state.homes.length).toBeGreaterThan(0)
    expect(new Set(state.homes.map((home) => JSON.stringify(home)))).toEqual(
      new Set([JSON.stringify({ accountId: 'acct-mate' })])
    )
    // The owner's buttons can't move its cards to his chat while it runs.
    await expect(
      answer.handler({ botId: BOT.id, card: 'path', values: ['guide-browser'] }, context)
    ).rejects.toThrow(SETUP_HOME_NOT_YOURS)
    await expect(start.handler({ botId: BOT.id, from: 'add-connector' }, context)).rejects.toThrow(
      SETUP_HOME_NOT_YOURS
    )
    runs.apply(BOT.id, 'owner', { action: 'cancel' })
    state.homes = []
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    expect(runs.get(BOT.id)?.home).toBe('owner')
    expect(state.homes).toEqual(['owner'])
  })
})

describe('repeated import path and re-opening a waiting setup (#60288)', () => {
  const readyForConnect = (clientStatus: 'done' | 'skipped' = 'done') => {
    const started = runs.apply(BOT.id, 'owner', {
      action: 'start',
      mode: clientStatus === 'skipped' ? 'unchosen' : 'guide-browser',
      home: 'owner'
    })
    if (clientStatus === 'skipped') {
      runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['import'] })
      return started
    }
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['guide-browser'] })
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'account', status: 'done' })
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'project', status: 'done' })
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'step', values: ['done', 'client'] })
    return started
  }

  it('re-posts the waiting connect card on start without re-notifying the bot', async () => {
    const started = readyForConnect('done')
    state.lines = []
    state.rewritten = []

    const reply = await start.handler({ botId: BOT.id, from: 'add-connector' }, context)

    expect(reply.run.id).toBe(started.id)
    expect(reply.run.steps.account?.status).toBe('done')
    expect(reply.run.steps.client?.status).toBe('done')
    expect(state.rewritten).toEqual(['connect'])
    expect(state.lines).toEqual([])
  })

  it('returns the original resumed run if replaced while awaiting card rewrite', async () => {
    const started = readyForConnect('done')
    state.lines = []
    state.rewritten = []
    state.onRewrite = () => {
      runs.apply(BOT.id, 'owner', { action: 'cancel' })
      runs.apply(BOT.id, 'owner', { action: 'start', mode: 'unchosen', home: 'owner' })
    }

    const reply = await start.handler({ botId: BOT.id, from: 'add-connector' }, context)

    expect(reply.run.id).toBe(started.id)
    expect(googleSetupTakesImportPath(reply.run)).toBe(false)
    expect(runs.get(BOT.id)?.id).not.toBe(started.id)
  })

  it('ignores repeated owner import answers once client is done or skipped and re-posts connect', async () => {
    for (const clientStatus of ['done', 'skipped'] as const) {
      if (runs.get(BOT.id)) {
        runs.apply(BOT.id, 'owner', { action: 'cancel' })
      }
      readyForConnect(clientStatus)
      const before = runs.get(BOT.id)
      expect(before?.steps.client?.status).toBe(clientStatus)
      state.lines = []
      state.rewritten = []

      await answer.handler({ botId: BOT.id, card: 'path', values: ['import'] }, context)

      expect(runs.get(BOT.id)).toEqual(before)
      expect(state.rewritten).toEqual(['connect'])
      expect(state.lines).toEqual([])
    }
  })

  it('preserves done steps when import is applied while client is still active', () => {
    runs.apply(BOT.id, 'owner', { action: 'start', mode: 'unchosen', home: 'owner' })
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'account', status: 'done' })
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'project', status: 'done' })
    runs.apply(BOT.id, 'bot', { action: 'step', step: 'client', status: 'active' })

    const updated = runs.apply(BOT.id, 'owner', {
      action: 'answer',
      card: 'path',
      values: ['import']
    })

    expect(updated.steps.account?.status).toBe('done')
    expect(updated.steps.project?.status).toBe('done')
    expect(updated.steps.apis?.status).toBe('skipped')
    expect(updated.steps.client?.status).toBe('skipped')
  })

  it('allows automatic import only on a fresh unchosen setup awaiting a key', () => {
    const fresh: GoogleSetupRun = {
      id: 'r1',
      botId: BOT.id,
      state: 'running',
      mode: 'unchosen',
      steps: {},
      answers: {},
      startedAt: 1,
      updatedAt: 1,
      revision: 1
    }
    expect(googleSetupTakesImportPath(fresh)).toBe(true)
    expect(googleSetupTakesImportPath({ ...fresh, steps: { client: { status: 'done' } } })).toBe(
      false
    )
    expect(googleSetupTakesImportPath({ ...fresh, steps: { client: { status: 'skipped' } } })).toBe(
      false
    )
    expect(
      googleSetupTakesImportPath({ ...fresh, answers: { path: { values: ['import'], at: 2 } } })
    ).toBe(false)
    expect(googleSetupTakesImportPath({ ...fresh, newApp: true })).toBe(false)
    expect(googleSetupTakesImportPath({ ...fresh, state: 'cancelled' })).toBe(false)
  })
})
