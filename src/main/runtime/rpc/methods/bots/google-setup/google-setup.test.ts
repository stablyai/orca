import { SETUP_HOME_NOT_YOURS } from '../chats/setup-home'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleSetupRuns } from '../../../../../google/google-setup-runs'
import type { GoogleClientView } from '../../../../../../shared/google/google-client-config'
import type { GoogleAccountView } from '../../../../../../shared/google/google-connect-types'
import type { RpcContext } from '../../../core'
import type * as ChatCards from '../../../../../google/google-setup-chat-cards'
import type { GoogleConnect } from '../../../../../google/google-connect'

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
    duringCheck: (() => void) | null
    connector: GoogleConnect | null
    home: string
  } => ({
    runs: null,
    offers: 0,
    shown: true,
    lines: [],
    homes: [],
    accounts: [],
    cards: [],
    rewritten: [],
    duringCheck: null,
    connector: null,
    home: ''
  })
)
const BOT: {
  id: string
  name: string
  google: boolean
  googleAccounts?: string[]
  chatSessionId: string
  folderWorkspaceId: string
} = {
  id: 'bot-1',
  name: 'Ada',
  google: true,
  chatSessionId: 'chat-1',
  folderWorkspaceId: 'folder-bot-1'
}
const OLD_CLIENT: GoogleClientView = {
  clientId: 'old',
  projectId: 'home',
  source: 'imported',
  savedAt: 1
}

vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => state.home
}))
vi.mock('../../../../../google/google-setup-runs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  googleSetupRuns: () => state.runs
}))
vi.mock('../../../../../google/google-connect-slot', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveGoogleConnect: async () =>
    state.connector ?? {
      client: async () => OLD_CLIENT,
      accounts: async () => state.accounts,
      checkAccounts: async () => state.accounts,
      checkClient: async () => null,
      clientCheck: async () => {
        state.duringCheck?.()
        return null
      }
    }
}))
vi.mock('../../../../../bots/access/bot-of-caller', () => ({
  BOT_TOKEN_ENDED: 'ended',
  botOfToken: (_runtime: unknown, token?: string) =>
    token ? { kind: 'bot', bot: BOT } : { kind: 'owner' }
}))
vi.mock('../../../../../bots/chats/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === BOT.chatSessionId ? BOT : null
}))
vi.mock('../../../../../google/google-card-reach', () => ({
  noWindowAnswersGoogleCards: () => false
}))
vi.mock('../../../../../google/google-setup-chat-cards', async (importOriginal) => {
  const waiting = await import('../../../../../../shared/google/google-setup-waiting-card')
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
    state.offers += 1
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
    getRuntimeId: () => 'rt-test',
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => [BOT] },
    lookAround: { botOfLook: () => null }
  }
} as unknown as RpcContext

let dir: string
let runs: GoogleSetupRuns
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-google-setup-start-'))
  state.home = dir
  state.connector = null
  BOT.google = true
  BOT.googleAccounts = undefined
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
})
afterEach(async () => {
  await runs.settled()
  rmSync(dir, { recursive: true, force: true })
})

describe('Google setup credential recovery', () => {
  const setupCompletionAccounts = async () => {
    const { GoogleConnect } = await import('../../../../../google/google-connect')
    const { saveGoogleAccount } = await import('../../../../../google/google-credential-store')
    const client = { clientId: 'old', clientSecret: 'secret' }
    for (const [email, connectedAt] of [
      ['forbidden@gmail.com', 1_000],
      ['allowed@gmail.com', 2_000]
    ] as const) {
      await saveGoogleAccount({
        email,
        client,
        refreshToken: `refresh-${email}`,
        accessToken: 'old-access',
        expiresAt: 1,
        grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        choices: ['gmail-readonly'],
        status: 'connected',
        services: [],
        connectedAt
      })
    }
    state.connector = new GoogleConnect({
      now: () => 3_000,
      client: async () => ({ ...client, source: 'imported', savedAt: 1 }),
      http: async (url, init) =>
        new Response(
          String(url).includes('oauth2.googleapis.com/token')
            ? JSON.stringify({
                access_token: 'renewed',
                expires_in: 3600,
                scope: String(init?.body).includes('forbidden')
                  ? 'https://www.googleapis.com/auth/gmail.modify'
                  : 'https://www.googleapis.com/auth/gmail.readonly'
              })
            : '{}'
        )
    })
  }

  it.each([true, false])(
    'completion preserves unrelated credentials with named account %s',
    async (named) => {
      await setupCompletionAccounts()
      const { readGoogleAccount } = await import('../../../../../google/google-credential-store')
      const { GOOGLE_SETUP_STEPS } =
        await import('../../../../../../shared/google/google-setup-run')
      BOT.googleAccounts = ['allowed@gmail.com']
      runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
      runs.apply(BOT.id, 'bot', {
        action: 'set',
        services: ['gmail-readonly'],
        ...(named ? { account: 'allowed@gmail.com' } : {})
      })
      for (const step of GOOGLE_SETUP_STEPS) {
        runs.apply(BOT.id, 'owner', { action: 'step', step, status: 'done' })
      }
      await write.handler({ botToken: 't', change: { action: 'done' } }, context)
      expect(runs.get(BOT.id)?.state).toBe('done')
      expect(await readGoogleAccount('allowed@gmail.com')).toMatchObject({
        status: 'connected',
        accessToken: 'renewed'
      })
      expect((await readGoogleAccount('allowed@gmail.com'))?.services).toContainEqual({
        service: 'gmail',
        state: 'ready'
      })
      expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
        status: 'connected',
        accessToken: 'old-access',
        refreshToken: 'refresh-forbidden@gmail.com',
        services: []
      })
    }
  )

  it('does not refresh a forbidden account selected when a bot completes setup', async () => {
    await setupCompletionAccounts()
    const { readGoogleAccount } = await import('../../../../../google/google-credential-store')
    const { GOOGLE_SETUP_STEPS } = await import('../../../../../../shared/google/google-setup-run')
    BOT.googleAccounts = ['allowed@gmail.com']
    runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
    runs.apply(BOT.id, 'bot', {
      action: 'set',
      services: ['gmail-readonly'],
      account: 'forbidden@gmail.com'
    })
    for (const step of GOOGLE_SETUP_STEPS) {
      runs.apply(BOT.id, 'owner', { action: 'step', step, status: 'done' })
    }
    const result = await write.handler({ botToken: 't', change: { action: 'done' } }, context)
    expect(result).toMatchObject({ run: { state: 'done' } })
    expect(runs.get(BOT.id)?.state).toBe('done')
    expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
      status: 'connected',
      accessToken: 'old-access',
      refreshToken: 'refresh-forbidden@gmail.com',
      services: []
    })
  })

  it('repairs only the selected account a bot is allowed to use', async () => {
    const { GoogleConnect } = await import('../../../../../google/google-connect')
    const { readGoogleAccount, saveGoogleAccount } =
      await import('../../../../../google/google-credential-store')
    const client = { clientId: 'old', clientSecret: 'secret' }
    for (const [email, connectedAt] of [
      ['allowed@gmail.com', 1_000],
      ['forbidden@gmail.com', 2_000]
    ] as const) {
      await saveGoogleAccount({
        email,
        client,
        refreshToken: 'refresh',
        accessToken: 'old-access',
        expiresAt: 1,
        grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        choices: ['gmail-readonly'],
        status: 'connected',
        services: [],
        connectedAt
      })
    }
    state.connector = new GoogleConnect({
      now: () => 3_000,
      client: async () => ({ ...client, source: 'imported', savedAt: 1 }),
      http: async (url) =>
        new Response(
          String(url).includes('oauth2.googleapis.com/token')
            ? JSON.stringify({ access_token: 'renewed', expires_in: 3600 })
            : '{}'
        )
    })
    BOT.googleAccounts = ['allowed@gmail.com']
    runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
    runs.apply(BOT.id, 'bot', { action: 'set', services: ['gmail-readonly'] })
    await write.handler(
      { botToken: 't', change: { action: 'set', account: 'forbidden@gmail.com' } },
      context
    )
    await read.handler({ botToken: 't' }, context)
    await read.handler({ botId: BOT.id }, { ...context, caller: { kind: 'local-cli' } })
    await read.handler({ botId: BOT.id }, context)
    expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
      status: 'connected',
      accessToken: 'old-access',
      services: []
    })
    expect((await readGoogleAccount('allowed@gmail.com'))?.services).toEqual([])

    BOT.google = false
    await write.handler(
      { botToken: 't', change: { action: 'set', account: 'allowed@gmail.com' } },
      context
    )
    expect(await readGoogleAccount('allowed@gmail.com')).toMatchObject({
      accessToken: 'old-access',
      services: []
    })

    BOT.google = true
    await read.handler({ botToken: 't' }, context)
    expect(await readGoogleAccount('allowed@gmail.com')).toMatchObject({
      accessToken: 'renewed',
      services: [{ service: 'gmail', state: 'ready' }]
    })
    expect((await readGoogleAccount('forbidden@gmail.com'))?.services).toEqual([])

    runs.apply(BOT.id, 'owner', { action: 'cancel' })
    runs.apply(BOT.id, 'owner', { action: 'start', home: { accountId: 'mate' } })
    runs.apply(BOT.id, 'bot', { action: 'set', services: ['gmail-readonly'] })
    runs.apply(BOT.id, 'owner', { action: 'step', step: 'client', status: 'done' })
    const { hostGoogle } = await import('./blocker')
    await hostGoogle()
    await read.handler({ botToken: 't' }, context)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads these fields for the teammate's Home.
    const teammate = {
      ...context,
      callerScope: { kind: 'bot-share', botId: BOT.id, accountId: 'mate', workspaceTier: true }
    } as unknown as RpcContext
    await answer.handler({ botId: BOT.id, card: 'services', values: ['gmail-readonly'] }, teammate)
    expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
      accessToken: 'old-access',
      services: []
    })

    BOT.google = false
    const owner = await read.handler({ botId: BOT.id }, { ...context, caller: { kind: 'desktop' } })
    expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
      accessToken: 'renewed',
      services: [{ service: 'gmail', state: 'ready' }]
    })
    expect(owner.run?.steps.connect?.status).toBe('done')

    const existing = await readGoogleAccount('forbidden@gmail.com')
    if (!existing) {
      throw new Error('Missing saved account')
    }
    await saveGoogleAccount({ ...existing, accessToken: 'old-access', expiresAt: 1, services: [] })
    runs.apply(BOT.id, 'owner', { action: 'cancel' })
    runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
    runs.apply(BOT.id, 'bot', { action: 'set', services: ['gmail-readonly'] })
    runs.apply(BOT.id, 'owner', { action: 'step', step: 'client', status: 'done' })
    BOT.google = true
    BOT.googleAccounts = ['forbidden@gmail.com']
    const bot = await read.handler({ botToken: 't' }, context)
    expect(await readGoogleAccount('forbidden@gmail.com')).toMatchObject({
      accessToken: 'renewed',
      services: [{ service: 'gmail', state: 'ready' }]
    })
    expect(bot.run?.steps.connect?.status).toBe('done')
  })
})

describe('read-only Google setup on older phones', () => {
  it.each([true, false])(
    'does not recover credentials or reconcile an unsupported phone run with named account %s',
    async (named) => {
      const { GoogleConnect } = await import('../../../../../google/google-connect')
      const { readGoogleAccount, saveGoogleAccount } =
        await import('../../../../../google/google-credential-store')
      const client = { clientId: 'old', clientSecret: 'secret' }
      await saveGoogleAccount({
        email: 'owner@gmail.com',
        client,
        refreshToken: 'refresh',
        accessToken: 'old-access',
        expiresAt: 1,
        grantedScopes: ['https://www.googleapis.com/auth/gmail.readonly'],
        choices: ['gmail-readonly'],
        status: 'connected',
        services: [],
        connectedAt: 1_000
      })
      state.connector = new GoogleConnect({
        now: () => 3_000,
        client: async () => ({ ...client, source: 'imported', savedAt: 1 }),
        http: async () =>
          new Response(JSON.stringify({ access_token: 'renewed', expires_in: 3600 }))
      })
      runs.apply(BOT.id, 'owner', { action: 'start', home: 'owner' })
      runs.apply(BOT.id, 'bot', { action: 'set', services: ['gmail-readonly'] })
      if (named) {
        runs.apply(BOT.id, 'bot', { action: 'set', account: 'owner@gmail.com' })
      }
      runs.apply(BOT.id, 'owner', { action: 'step', step: 'client', status: 'done' })
      const before = structuredClone(runs.get(BOT.id))
      const phone = {
        ...context,
        caller: { kind: 'paired-device' as const, deviceId: 'phone' },
        callerScope: { kind: 'mobile' as const },
        clientCapabilities: []
      }
      await expect(read.handler({ botId: BOT.id }, phone)).rejects.toThrow(
        'Update Orca on your phone to continue this Google setup.'
      )
      expect(await readGoogleAccount('owner@gmail.com')).toMatchObject({
        accessToken: 'old-access',
        services: []
      })
      expect(runs.get(BOT.id)).toEqual(before)
      await read.handler(
        { botId: BOT.id },
        { ...phone, clientCapabilities: ['google.gmailReadOnly.v1'] }
      )
      expect(await readGoogleAccount('owner@gmail.com')).toMatchObject({
        accessToken: 'renewed',
        services: [{ service: 'gmail', state: 'ready' }]
      })
      expect(runs.get(BOT.id)?.steps.connect?.status).toBe('done')
    }
  )

  it('refuses an unreadable run before an older phone can act on it', async () => {
    await start.handler({ botId: BOT.id, from: 'add-connector' }, context)
    runs.apply(BOT.id, 'bot', { action: 'set', services: ['gmail-readonly', 'calendar'] })
    const phone = { ...context, callerScope: { kind: 'mobile' as const }, clientCapabilities: [] }
    await expect(read.handler({ botId: BOT.id }, phone)).rejects.toThrow(
      'Update Orca on your phone to continue this Google setup.'
    )
    await expect(
      write.handler(
        { botId: BOT.id, change: { action: 'set', services: ['gmail', 'calendar'] } },
        phone
      )
    ).rejects.toThrow('Update Orca on your phone to continue this Google setup.')
    expect(runs.get(BOT.id)?.services).toEqual(['gmail-readonly', 'calendar'])
    const updatedPhone = {
      ...phone,
      clientCapabilities: ['google.gmailReadOnly.v1']
    }
    expect((await read.handler({ botId: BOT.id }, updatedPhone)).run?.services).toEqual([
      'gmail-readonly',
      'calendar'
    ])
  })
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
