import { describe, expect, it, vi } from 'vitest'
import { GOOGLE_OWNER_ONLY } from '../../../bots/connectors/bot-google-access'
import { googleCallerAccount } from '../google-caller-api'
import { GOOGLE_METHODS, googleConnectedLine } from './google'

const BOT_TOKEN = 'scout-token'
const setDefaultAccount = vi.fn(async (email: string) => email)
const disconnect = vi.fn()
const tellBotCardAnswer = vi.fn(async () => ({ sent: true }))
const computerDefaultAccount = vi.fn(async () => 'me@work.com')
const checkAccounts = vi.fn(async (_only?: (email: string) => boolean) => [
  hostAccount('Me@Gmail.com')
])
type DefaultRead = { email: string } | { unreadable: string; accounts: string[] }
const computerDefault: { read: DefaultRead } = vi.hoisted(() => ({
  read: { email: 'me@work.com' }
}))
const hostAccount = (email: string) => ({
  email,
  status: 'connected',
  services: [],
  connectedAt: 0
})

vi.mock('../../../bots/tool-relay/bot-tool-relay', () => ({
  botToolRelay: { botOf: (token: string) => (token === BOT_TOKEN ? 'scout' : null) }
}))
vi.mock('../../../google/google-credential-store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readGoogleDefaultAccount: async () => computerDefault.read
}))
vi.mock('./bots-offer-answer', () => ({
  tellBotCardAnswer
}))
vi.mock('../../../google/google-connect-slot', () => ({
  resolveGoogleConnect: async () => ({
    setDefaultAccount,
    disconnect,
    importClient: vi.fn(),
    exportClient: vi.fn(),
    accounts: async () => [hostAccount('me@work.com'), hostAccount('Me@Gmail.com')],
    client: async () => ({ clientId: 'client' }),
    clientCheck: async () => null,
    checkClient: async () => null,
    checkAccounts,
    defaultAccount: computerDefaultAccount
  })
}))

function runtime(bot: { google: boolean; googleAccounts?: string[] }) {
  let saved = { id: 'scout', name: 'Scout', members: [], ...bot }
  return {
    bots: {
      enabled: () => true,
      list: () => [saved],
      assertEnabled: () => {},
      update: async (_id: string, edit: (current: typeof saved) => Partial<typeof saved>) => {
        saved = { ...saved, ...edit(saved) }
        return saved
      }
    }
  }
}

function call(
  name: string,
  params: Record<string, unknown>,
  google: boolean | { google: boolean; googleAccounts?: string[] }
) {
  const method = GOOGLE_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these runtime fields.
  const ctx = { runtime: runtime(typeof google === 'boolean' ? { google } : google) } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each call passes that method's own params.
  return (method.handler as (params: unknown, ctx: unknown) => Promise<unknown>)(params, ctx)
}

describe('google methods from a bot run', () => {
  it('lets a bot with Google on set the default account, and refuses one with Google off', async () => {
    await expect(
      call('google.default.set', { botToken: BOT_TOKEN, account: 'me@example.com' }, true)
    ).resolves.toEqual({ defaultAccount: 'me@example.com' })
    expect(setDefaultAccount).toHaveBeenCalledWith('me@example.com')

    setDefaultAccount.mockClear()
    await expect(
      call('google.default.set', { botToken: BOT_TOKEN, account: 'me@example.com' }, false)
    ).rejects.toThrow(/Google is off for Scout/)
    await expect(
      call('google.default.set', { botToken: 'ended', account: 'me@example.com' }, true)
    ).rejects.toThrow(/token has ended/)
    expect(setDefaultAccount).not.toHaveBeenCalled()
  })

  it('still refuses the other owner-only Google changes', async () => {
    const refused = [
      call('google.disconnect', { botToken: BOT_TOKEN, account: 'me@example.com' }, true),
      call('google.client.import', { botToken: BOT_TOKEN, file: '/x.json' }, true),
      call('google.client.export', { botToken: BOT_TOKEN }, true),
      call('google.bot.set', { botToken: BOT_TOKEN, botId: 'scout', on: true }, true)
    ]
    for (const attempt of refused) {
      await expect(attempt).rejects.toThrow(GOOGLE_OWNER_ONLY)
    }
    expect(disconnect).not.toHaveBeenCalled()
  })

  it('keeps a bot with chosen accounts to them, and its default to its own', async () => {
    const scout = { google: true, googleAccounts: ['me@gmail.com'] }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: googleCallerAccount reads only these runtime fields.
    const ctx = { runtime: runtime(scout) } as never
    await expect(
      googleCallerAccount({ botToken: BOT_TOKEN, account: 'me@work.com' }, ctx)
    ).rejects.toThrow("Scout can't use me@work.com")
    await expect(
      googleCallerAccount({ botToken: BOT_TOKEN, account: 'ME@gmail.com' }, ctx)
    ).resolves.toBe('ME@gmail.com')
    // The computer default (me@work.com) isn't Scout's, so its first account is.
    await expect(googleCallerAccount({ botToken: BOT_TOKEN }, ctx)).resolves.toBe('me@gmail.com')
    await expect(
      call('google.default.set', { botToken: BOT_TOKEN, account: 'me@work.com' }, scout)
    ).rejects.toThrow("Scout can't use me@work.com")

    // Google on with no list is every account: the owner's choice passes through unchanged.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    const every = { runtime: runtime({ google: true }) } as never
    await expect(
      googleCallerAccount({ botToken: BOT_TOKEN, account: 'me@work.com' }, every)
    ).resolves.toBe('me@work.com')
    await expect(googleCallerAccount({ botToken: BOT_TOKEN }, every)).resolves.toBeUndefined()
  })
})

describe('a stale save', () => {
  it('is refused when the bot changed since the caller read it, and saves nothing', async () => {
    const method = GOOGLE_METHODS.find((entry) => entry.name === 'google.bot.set')!
    // Another window took me@work.com off after this one opened the picker on both.
    const ctx = { runtime: runtime({ google: true, googleAccounts: ['me@gmail.com'] }) }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const handler = method.handler as (params: unknown, ctx: unknown) => Promise<{ bot: unknown }>
    const set = (params: Record<string, unknown>) =>
      handler(method.params!.parse({ botId: 'scout', on: true, ...params }), ctx)
    const stale = { on: true, accounts: ['me@work.com', 'me@gmail.com'] }
    await expect(
      set({ accounts: ['me@work.com', 'me@gmail.com', 'me@home.com'], basedOn: stale })
    ).rejects.toThrow('changed since you opened them')
    expect(ctx.runtime.bots.list()[0]?.googleAccounts).toEqual(['me@gmail.com'])
    // Turned off elsewhere: a stale "every account" read can't turn it back on.
    await expect(set({ allAccounts: true, basedOn: { on: false } })).rejects.toThrow(
      'changed since you opened them'
    )
    // Read as it is now (any case), or not sent by an older client, it saves.
    await set({
      accounts: ['me@gmail.com', 'me@home.com'],
      basedOn: { on: true, accounts: ['ME@gmail.com'] }
    })
    expect(ctx.runtime.bots.list()[0]?.googleAccounts).toEqual(['me@gmail.com', 'me@home.com'])
    await set({ accounts: ['me@gmail.com'] })
    expect(ctx.runtime.bots.list()[0]?.googleAccounts).toEqual(['me@gmail.com'])

    // A stray stored entry echoes back as read and still matches, so it never blocks a save.
    ctx.runtime.bots.list()[0]!.googleAccounts = ['me@gmail.com', 'stray']
    await set({
      accounts: ['me@gmail.com'],
      basedOn: { on: true, accounts: ['stray', 'me@gmail.com'] }
    })
    expect(ctx.runtime.bots.list()[0]?.googleAccounts).toEqual(['me@gmail.com'])
  })
})

describe('google.bot.connected email normalization', () => {
  it('compares connected and default Google emails with googleEmailKey', async () => {
    expect(googleConnectedLine('ME@WORK.COM', 'me@work.com')).toBe(
      'Connected Google account ME@WORK.COM (now the default).'
    )
    expect(googleConnectedLine('me@gmail.com', 'me@work.com')).toBe(
      'Connected Google account me@gmail.com (the default stays me@work.com).'
    )

    tellBotCardAnswer.mockClear()
    await expect(
      call(
        'google.bot.connected',
        { botId: 'scout', account: 'me@gmail.com', sessionId: 'sess-1' },
        true
      )
    ).resolves.toEqual({ sent: true })
    expect(tellBotCardAnswer).toHaveBeenLastCalledWith(
      expect.anything(),
      'scout',
      'sess-1',
      'Connected Google account me@gmail.com (the default stays me@work.com).'
    )

    await expect(
      call(
        'google.bot.connected',
        { botId: 'scout', account: 'ME@WORK.COM', sessionId: 'sess-2' },
        true
      )
    ).resolves.toEqual({ sent: true })
    expect(tellBotCardAnswer).toHaveBeenLastCalledWith(
      expect.anything(),
      'scout',
      'sess-2',
      'Connected Google account ME@WORK.COM (now the default).'
    )

    await expect(
      call(
        'google.bot.connected',
        { botId: 'scout', account: 'other@example.com', sessionId: 'sess-3' },
        true
      )
    ).rejects.toThrow("other@example.com isn't connected on this computer.")
  })
})
