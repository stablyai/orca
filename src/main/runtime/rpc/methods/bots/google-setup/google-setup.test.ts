import { SETUP_HOME_NOT_YOURS } from '../chats/setup-home'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleSetupRuns } from '../../../../../google/google-setup-runs'
import type { Bot } from '#shared/bot-types'
import type { GoogleClientView } from '#shared/google/google-client-config'
import type { GoogleAccountView } from '#shared/google/google-connect-types'
import type { RpcContext } from '../../../core'
import type * as ChatCards from '../../../../../google/google-setup-chat-cards'

const state = vi.hoisted(
  (): {
    runs: GoogleSetupRuns | null
    offers: unknown[]
    shown: boolean
    lines: string[]
    homes: unknown[]
    accounts: GoogleAccountView[]
    cards: string[]
    rewritten: string[]
    duringCheck: (() => void) | null
  } => ({
    runs: null,
    offers: [],
    shown: true,
    lines: [],
    homes: [],
    accounts: [],
    cards: [],
    rewritten: [],
    duringCheck: null
  })
)
const BOT: Pick<Bot, 'id' | 'name' | 'google' | 'googleAccounts' | 'folderWorkspaceId'> & {
  chatSessionId: string
  shares: unknown[]
} = {
  id: 'bot-1',
  name: 'Ada',
  google: true,
  chatSessionId: 'chat-1',
  shares: [{ kind: 'account', accountId: 'acct-mate', homeSessionId: 'mate-home' }],
  folderWorkspaceId: 'folder-bot-1'
}
const OLD_CLIENT: GoogleClientView = {
  clientId: 'old',
  projectId: 'home',
  source: 'imported',
  savedAt: 1
}

vi.mock('../../../../../google/google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../../../../../google/google-connect-slot', () => ({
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
vi.mock('../../../../../bots/access/bot-of-caller', () => ({
  BOT_TOKEN_ENDED: 'ended',
  botOfToken: (_runtime: unknown, token?: string) =>
    token ? { kind: 'bot', bot: BOT } : { kind: 'owner' }
}))
vi.mock('../../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    [BOT.chatSessionId, 'side-chat'].includes(sessionId) ? BOT : null
}))
vi.mock('../../../../../google/google-card-reach', () => ({
  noWindowAnswersGoogleCards: () => false
}))
vi.mock('../../../../../google/google-setup-chat-cards', async (importOriginal) => {
  const waiting = await import('#shared/google/google-setup-waiting-card')
  const real = await importOriginal<typeof ChatCards>()
  return {
    ...real,
    // The cards a change calls for, without a chat to write them in.
    writeGoogleSetupCards: (...[, prev, next]: Parameters<typeof real.writeGoogleSetupCards>) => {
      const due = real.googleSetupCardsDue(prev, next)
      state.cards.push(...due.map((ref) => ref.card))
      return due
    },
    rewriteGoogleSetupWaitingCard: (
      ...[, run]: Parameters<typeof real.rewriteGoogleSetupWaitingCard>
    ) => {
      const card = waiting.googleSetupWaitingCard(run)
      state.rewritten.push(card?.card ?? 'none')
    }
  }
})
vi.mock('../../../../../bots/chats/bot-chat-session', () => ({
  runtimeBotChats: () => ({
    sendToChat: async (_botId: string, of: unknown, line: string) => {
      state.lines.push(line)
      state.homes.push(of)
      return { sessionId: BOT.chatSessionId }
    }
  })
}))
vi.mock('../requests/connector-offer', () => ({
  offerConnectorCard: async (...args: [unknown, unknown, unknown, unknown, string]) => {
    state.offers.push(args[1])
    return {
      shown: state.shown,
      message: state.shown ? `${args[4]} (with note)` : 'No card was shown.'
    }
  }
}))

const { GOOGLE_SETUP_METHODS } = await import('./google-setup')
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
    parts: {
      bots: {
        lookAround: { botOfLook: () => null },
        records: { assertEnabled: () => {}, enabled: () => true, list: () => [BOT] }
      },
      host: {
        getRuntimeId: () => 'rt-test'
      }
    }
  }
} as unknown as RpcContext

let dir: string
let runs: GoogleSetupRuns
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-start-'))
  runs = new GoogleSetupRuns(() => join(dir, 'runs.json'))
  state.runs = runs
  state.offers = []
  state.shown = true
  state.lines = []
  state.homes = []
  state.duringCheck = null
  state.accounts = []
  state.cards = []
  state.rewritten = []
  BOT.google = true
  delete BOT.googleAccounts
})
afterEach(async () => {
  await runs.settled()
  rmSync(dir, { recursive: true, force: true })
})

describe('Stop setup', () => {
  const waitingOnPublish = (): void => {
    runs.apply(BOT.id, 'owner', { action: 'start' })
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['guide-browser'] })
    runs.apply(BOT.id, 'bot', { action: 'need-user', step: 'publish', note: 'Click Publish app.' })
  }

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

describe('signed in, before the owner lets the bot use the account', () => {
  const EMAIL = 'owner@example.com'
  const ADD = { botId: BOT.id, card: 'step' as const, values: ['done', 'connect'] }
  const signedIn = (): string => {
    runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['import'] })
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'services', values: ['calendar'] })
    state.accounts = [
      {
        email: EMAIL,
        status: 'connected',
        connectedAt: 5,
        app: { clientId: OLD_CLIENT.clientId },
        services: [{ service: 'calendar', state: 'ready' }]
      }
    ]
    return runs.get(BOT.id)?.id ?? ''
  }

  it.each([
    ['off', { google: false }],
    ['kept to another account', { google: true, googleAccounts: ['other@example.com'] }]
  ])('keeps the setup waiting on Add with Google %s', async (_name, access) => {
    Object.assign(BOT, access)
    signedIn()
    const { run } = await read.handler({ botId: BOT.id }, context)
    expect(run?.state).toBe('running')
    expect(run?.steps.connect).toBeUndefined()
    await expect(
      write.handler({ botToken: 't', change: { action: 'done' } }, context)
    ).rejects.toThrow()
    expect(runs.get(BOT.id)?.state).toBe('running')
    expect(state.cards).not.toContain('connected')
    expect(BOT).toMatchObject(access)
    Object.assign(BOT, { google: true, googleAccounts: [EMAIL] })
    expect((await read.handler({ botId: BOT.id }, context)).run?.state).toBe('done')
  })

  it('takes Add on a run that already finished without it, and tells the bot', async () => {
    const runId = signedIn()
    await read.handler({ botId: BOT.id }, context)
    expect(runs.get(BOT.id)?.state).toBe('done')
    await answer.handler({ ...ADD, runId }, context)
    expect(state.lines).toEqual(['Card google-setup/step answered: done, connect'])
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

  const agent: RpcContext = {
    ...teammate,
    caller: { kind: 'paired-device', deviceId: 'mate-device', agent: true }
  }

  it('offers Google in their own Home, and an agent here in the chat it ran from', async () => {
    const change = { action: 'start' as const }
    const from = (callerSessionId: string) => ({ botId: BOT.id, change, callerSessionId })
    await write.handler(from(BOT.chatSessionId), agent)
    await write.handler(from('side-chat'), { ...context, caller: { kind: 'local-cli' } })
    expect(state.offers).toEqual(['mate-home', 'side-chat'])
  })

  it('stays theirs from an agent’s client too: the owner’s running setup is refused', async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    runs.apply(BOT.id, 'owner', { action: 'answer', card: 'path', values: ['guide-browser'] })
    const owners = runs.get(BOT.id)
    for (const params of [
      { change: { action: 'step' as const, step: 'client' as const, status: 'active' as const } },
      { change: { action: 'step' as const, step: 'client' as const, status: 'done' as const } },
      { change: { action: 'done' as const } },
      {
        change: { action: 'start' as const, newApp: true as const },
        callerSessionId: BOT.chatSessionId
      }
    ]) {
      await expect(write.handler({ botId: BOT.id, ...params }, agent)).rejects.toThrow(
        SETUP_HOME_NOT_YOURS
      )
    }
    expect(runs.get(BOT.id)).toEqual(owners)
    expect(state.rewritten).toEqual([])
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
