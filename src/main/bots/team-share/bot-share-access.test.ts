import { mkdtempSync, rmSync } from 'node:fs'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { z } from 'zod'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { botHomeActsFor, botShareAskerOf } from '#shared/bots/chats/bot-home-of'
import type { BotTeam } from '#shared/bots/sharing/bot-share-role'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { viewOnlyText } from '#shared/bots/sharing/bot-view-only-text'
import { botAutomationServiceOptions } from '../../automations/bot-automation-service-wiring'
import { ConnectorBotPurposes } from '../../connector-cloud/connector-bot-purposes'
import { connectorBots } from '../../connector-cloud/connector-places'
import { postSlackMirrorMessage } from '../../external-conversations/slack-mirror-cloud'
import { journalCloseLabel } from '../soul-memory/bot-memory-journal'
import { runtimeBotAutomationSessions } from '../runs/bot-automation-sessions'
import { askedByLine } from '../access/bot-owner-writes'
import { botTurnAskerLine, botTurnAudienceOf } from '../turns/bot-turn-audience'
import { makeTestBot } from '../core/bot.test-fixture'
import { typedByOf } from '../../runtime/rpc/callers/rpc-caller-typed-by'
import { ownerActor } from '../../runtime/rpc/methods/bots/items/owner-person'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { botShareCallerScopeOf } from '../../runtime/rpc/server/pairing/device-principal'
import { BOTS_SHARE_WORKSPACES_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { botShareAsker } from './bot-share-chats'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { endBotShare } from './end-bot-share'
import {
  botShareDeviceGranted,
  botShareListedBots,
  botSharedWithAccount,
  removeBotShare,
  type BotShareDevices
} from './bot-share-access'
import { botSharePageOf } from './bot-share-page-read'
import {
  matesComputer,
  rig,
  rolesOf,
  saveTeam,
  settleTeamRig,
  team
} from './team-member-role.test-fixture'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { B, OTHER, TEAMMATE } from './teammate-tabs.test-support'

const PageAnswer = z.object({ result: z.object({ page: z.looseObject({}) }) })

const alice: BotShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: 'acct-alice',
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1
}
const bob: BotShare = { kind: 'invite', shareId: 'share-bob', email: 'bob@example.com', addedAt: 1 }

describe('a person the bot is shared with as View only', () => {
  const viewed = makeTestBot({ id: 'bot-1', viewOnlyShares: [alice] })
  // The purpose's cut falls inside the address, after `bob@exampl`.
  const cutInAddress = `Books from https://example.com/${'a'.repeat(73)}?cid=bob@example.com`
  const desk = {
    deviceId: 'desk',
    botId: 'bot-1',
    accountId: 'acct-alice',
    scope: 'runtime' as const,
    devicePublicKeyB64: 'key',
    pairedAt: 1
  }

  it('is no teammate: only their own computer signs in, and never as more than a viewer', () => {
    expect(botSharedWithAccount([viewed], desk)).toBe(false)

    expect(botShareDeviceGranted([viewed], desk)).toBe(true)
    const accountPhone = { accountId: 'acct-alice', sessionId: 'phone-1', phoneKey: 'key' }
    for (const phone of [
      { ...desk, scope: 'mobile' as const },
      { ...desk, parentDeviceId: 'other-desk' },
      { ...desk, accountPhone }
    ]) {
      expect(botShareDeviceGranted([viewed], phone)).toBe(false)
    }
    expect(botShareDeviceGranted([viewed], { ...desk, accountId: 'acct-eve' })).toBe(false)
    const declined = { ...viewed, viewOnlyShares: [{ ...alice, declinedAt: 2 }] }
    expect(botShareDeviceGranted([declined], desk)).toBe(false)

    expect(botShareCallerScopeOf(desk, [BOTS_SHARE_WORKSPACES_CAPABILITY], 'view')).toEqual({
      kind: 'bot-share',
      botId: 'bot-1',
      accountId: 'acct-alice',
      member: true,
      paused: true,
      viewOnly: true
    })
  })

  it('loses their devices when removed, and nobody with full access is touched', async () => {
    let saved: Bot = makeTestBot({ id: 'bot-1', shares: [bob], viewOnlyShares: [alice] })
    const revokeBotShareDevices = vi.fn<BotShareDevices['revokeBotShareDevices']>(async () => true)
    await removeBotShare(
      {
        update: async (_botId, edit) => {
          saved = { ...saved, ...edit(saved) }
          return saved
        },
        devices: { revokeBotShareDevices },
        automations: { list: () => [], pause: async () => {} },
        onTeam: true
      },
      'bot-1',
      'share-alice'
    )
    expect(revokeBotShareDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')
    expect(saved).toMatchObject({ shares: [bob], viewOnlyShares: [] })
  })

  it('reads on the page only what the owner turned on, and no address, id, path, key or password', () => {
    const facts = {
      soul: 'Reviews what owner@example.com sends',
      ownerName: 'owner@example.com',
      counts: { working: 1, done: 2 },
      items: [
        { title: 'Reply to bob@example.com', status: 'working' as const },
        { title: 'Book example.com/?cid=bob%40example.com', status: 'working' as const },
        { title: 'Post with xoxb-1234567890-invented', status: 'waiting' as const },
        { title: 'Sign in, password: invented-pass', status: 'needs_you' as const }
      ],
      automations: ['Morning%20report']
    }
    const bot = makeTestBot({
      id: 'bot-secret',
      name: 'Scout',
      folder: 'folder-secret',
      folderWorkspaceId: 'home-secret',
      chatSessionId: 'chat-secret',
      members: [
        { id: 'U-secret', name: 'Sam', source: 'slack', workspaceId: 'T-secret' },
        { id: 'U-unnamed', name: 'kim@example.com', source: 'slack', workspaceId: 'T-secret' }
      ],
      slack: { appId: 'A-secret', teamId: 'T-secret', ownerUserId: 'U-secret' },
      shares: [bob],
      viewOnlyShares: [alice]
    })
    const always = {
      name: 'Scout',
      avatar: null,
      purpose: 'Reviews what … sends',
      ownerName: null,
      paused: false,
      counts: { working: 1, waiting: 0, needs_you: 0, done: 2 }
    }
    const itemTitles = [
      { title: 'Reply to …', status: 'working' },
      { title: 'Book …', status: 'working' },
      { title: '…', status: 'waiting' },
      { title: '…', status: 'needs_you' }
    ]
    const automations = ['Morning%20report']
    const access = { services: ['slack'], permissionMode: 'ask', whoCanAsk: ['Sam'] }
    const page = (sharePage?: Bot['sharePage']) => botSharePageOf({ ...bot, sharePage }, facts)
    expect(page()).toEqual(always)
    expect(page({ itemTitles: true })).toEqual({ ...always, itemTitles })
    expect(page({ automations: true })).toEqual({ ...always, automations })
    expect(page({ access: true })).toEqual({ ...always, access })
    const everything = page({ itemTitles: true, automations: true, access: true })
    expect(JSON.stringify(everything)).not.toMatch(/secret|@|%40|acct-|share-|unnamed/)
    expect(botSharePageOf(bot, { ...facts, soul: cutInAddress }).purpose).toBe('Books from https:…')
  })

  it.each([
    ['Ask "first last"@example.com today', 'Ask … today'],
    ['Ask "first last"%40example.com today', 'Ask … today'],
    ['Ask "first last"@[192.0.2.1] today', 'Ask … today'],
    ['Ask alice@[192.0.2.1] today', 'Ask … today'],
    ['Ask alice%40[IPv6:2001:db8::1] today', 'Ask … today'],
    ['Ask a%40b%40example.com today', 'Ask … today'],
    ['meet @ 5', 'meet @ 5'],
    ['meet @[5.30] or bob@[home]', 'meet @[5.30] or bob@[home]'],
    ['"quoted" text', '"quoted" text']
  ])('reads an address in any form as …, and other text as written: %s', (text, shown) => {
    expect(viewOnlyText(text)).toBe(shown)
  })

  it('reads hostile text of any length', () => {
    const length = 100_000
    expect(viewOnlyText('%40'.repeat(length))).toBe('%40'.repeat(length))
    expect(viewOnlyText('@'.repeat(length))).toBe('@'.repeat(length))
    expect(viewOnlyText(`${'"'.repeat(length)}@example.com`)).toBe(`${'"'.repeat(length - 2)}…`)
  })

  it('names the bot in the hello cleaned for view-only people, and as written for anyone else', () => {
    // The hello's cut falls inside the address, after `bob@example.`.
    const cutName = `${'a '.repeat(94)}bob@example.com`
    const named = (name: string, viewOnlyShares: BotShare[]) =>
      connectorBots(
        { getBots: () => [makeTestBot({ id: 'bot-1', name, shares: [bob], viewOnlyShares })] },
        true,
        [],
        null
      )[0]?.name
    expect(named('Scout for bob@example.com', [alice])).toBe('Scout for …')
    expect(named('Scout, token: invented-pass', [alice])).toBe('…')
    expect(named(cutName, [alice])).toBe(`${'a '.repeat(94)}…`)
    expect(named('Scout for bob@example.com', [])).toBe('Scout for bob@example.com')
  })

  it('has the invitation carry the purpose cleaned too, and none until that is read', async () => {
    vi.stubEnv('ORCA_TEST_TEAM_SHARING', '1')
    try {
      let bot = makeTestBot({ id: 'bot-1', shares: [bob] })
      let soul = 'Reviews what owner@example.com sends'
      const purposes = new ConnectorBotPurposes({ bots: () => [bot], readSoul: async () => soul })
      const purposeOf = (one: Pick<Bot, 'id' | 'viewOnlyShares'>) => purposes.of(one)
      const sent = () =>
        connectorBots({ getBots: () => [bot] }, true, [], null, purposeOf)[0]?.botPurpose
      await purposes.refresh()
      expect(sent()).toBe('Reviews what owner@example.com sends')

      bot = { ...bot, viewOnlyShares: [alice] }
      expect(sent()).toBeUndefined()
      await purposes.refresh()
      expect(sent()).toBe('Reviews what … sends')
      soul = cutInAddress
      await purposes.refresh()
      expect(sent()).toBe('Books from https:…')
      soul = 'Signs in, password: invented-pass'
      await purposes.refresh()
      expect(sent()).toBe('…')

      bot = { ...bot, viewOnlyShares: [] }
      await purposes.refresh()
      expect(sent()).toBe('Signs in, password: invented-pass')
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('somebody View only, on the host’s real runtime', () => {
  withTeamSharingOn()
  afterEach(settleTeamRig)

  it('reads one page and nothing else when the agent is shared with them as View only', async () => {
    const r = await rig()
    // On the agent's team as an Admin too: it never makes it more.
    await r.runtime.parts.bots.records.update(TEAMMATE.botId, ({ shares = [] }) => ({
      viewOnlyShares: shares.flatMap((share) =>
        share.kind === 'account' && share.accountId === TEAMMATE.accountId
          ? [{ ...share, shareId: 'view-mate' }]
          : []
      )
    }))
    await saveTeam(r, team('admin'))
    expect(rolesOf(r).accessOf(TEAMMATE)).toBe('view')
    const mate = await matesComputer(r)

    const { botId } = TEAMMATE
    const read = await mate.call('bots.sharePage.read', { botId })
    expect(read).toMatchObject({ ok: true })
    expect(Object.keys(PageAnswer.parse(read).result.page).sort()).toEqual([
      'avatar',
      'counts',
      'name',
      'ownerName',
      'paused',
      'purpose'
    ])
    const refused = { ok: false, error: { code: 'forbidden', data: { reason: 'bot_view_only' } } }
    const worktree = `id:${r.home}`
    const calls: [string, object][] = [
      ['bots.list', {}],
      ['bots.chat.open', { botId }],
      ['agentSession.history', { sessionId: B, direction: 'tail' }],
      ['agentSession.subscribeStatus', {}],
      ['files.readDir', { worktree, relativePath: '' }],
      ['files.watch', { worktree }],
      ['terminal.list', {}],
      ['automation.list', {}],
      ['bots.update', { botId, updates: { name: 'Mine' } }],
      ['bots.teamShares.setPage', { botId, part: 'access', shown: true }],
      ['bots.teamShares.add', { botId, emails: ['mate@example.com'] }],
      ['agentSessionAttachment.uploadAbort', { uploadId: 'upload-1' }]
    ]
    for (const [method, params] of calls) {
      expect(await mate.call(method, params), method).toMatchObject(refused)
    }
  })

  const viewing = {
    kind: 'account',
    shareId: 'view-mate',
    accountId: TEAMMATE.accountId,
    name: 'Mate',
    email: 'usr_mate@example.com',
    addedAt: 1
  } as const
  const invited = {
    kind: 'invite',
    shareId: 'view-mate',
    email: 'mate@example.com',
    addedAt: 1
  } as const
  it.each<[string, 'view' | 'none', BotShare, BotTeam | null]>([
    ['is View only now', 'view', { ...viewing, acceptedAt: 1 }, null],
    ['declined their View only invite', 'none', { ...viewing, declinedAt: 2 }, null],
    // Nothing but the team says whose email it is.
    ['is only invited as View only, by their email on the team', 'none', invited, team('admin')]
  ])('does no work for somebody who %s, nor a check command', async (_, access, share, onTeam) => {
    const r = await rig()
    const { records } = r.runtime.parts.bots
    await records.update(TEAMMATE.botId, ({ shares = [] }) => ({
      shares: shares.filter(({ shareId }) => shareId !== 'team-key-1-mate'),
      viewOnlyShares: [share]
    }))
    await saveTeam(r, onTeam)
    expect(rolesOf(r).accessOf(TEAMMATE)).toBe(access)
    const bot = records.list().find((entry) => entry.id === TEAMMATE.botId)!
    const sessions = runtimeBotAutomationSessions(r.runtime)
    const { botPrecheckRefusal } = botAutomationServiceOptions(r.runtime)
    const madeFor = (home: string) =>
      ({ botId: bot.id, runsIn: 'new', resultsTo: 'none', home }) as const

    const mates = madeFor(TEAMMATE.accountId)
    expect(() => sessions.homeOf(bot, mates)).toThrow('has this bot as View only')
    expect(botPrecheckRefusal(bot, mates)).toContain('has this bot as View only')
    // Known by a login linked to their account, in any app, also in a chat of somebody with full access.
    const { accountId: mate } = TEAMMATE
    for (const login of [{ viaAccount: mate }, { sharedAccount: mate }]) {
      const person = { kind: 'person', source: 'github', userId: '77', workspaceId: null } as const
      const isFor = { ...person, role: 'member', ...login } as const
      const { home: _home, ...inNoHome } = { ...mates, isFor }
      const targets: AutomationBotTarget[] = [inNoHome, { ...inNoHome, home: OTHER.accountId }]
      for (const target of targets) {
        expect(() => sessions.homeOf(bot, target)).toThrow('has this bot as View only')
        expect(botPrecheckRefusal(bot, target)).toContain('has this bot as View only')
      }
    }
    // Shared by hand, and on neither list, as after the owner resumed a removed person's.
    for (const accountId of [OTHER.accountId, 'usr_removed']) {
      expect(sessions.homeOf(bot, madeFor(accountId))).toEqual({ accountId })
      expect(botPrecheckRefusal(bot, madeFor(accountId))).toBeNull()
    }
  })
})

describe('teammate access from the share list', () => {
  it('lists a teammate the bot’s row, avatar, people and connectors, never the links’ account; the owner’s Home by its id alone', () => {
    const shared = makeTestBot({
      id: 'bot-1',
      avatarColor: '#3366ff',
      members: [{ id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' }],
      handedPairedWorkspaces: [{ environmentId: 'env-secret', worktreeId: 'wt-secret' }],
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'U-OWNER' },
      offerAnswers: [
        { cardId: 'card-declined', dismissed: true },
        { cardId: 'card-accepted', dismissed: true, sent: { chosen: ['owner@example.com'] } },
        { cardId: 'card-sent-only', sent: { chosen: ['ws-secret'] } }
      ],
      chatSessionId: 'owner-home',
      shares: [alice]
    })
    const [listed] = botShareListedBots([shared], { botId: 'bot-1', accountId: 'acct-alice' })
    expect(listed).toMatchObject({
      id: 'bot-1',
      name: shared.name,
      folderWorkspaceId: shared.folderWorkspaceId,
      agent: shared.agent,
      avatarColor: '#3366ff',
      members: [{ id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' }],
      slack: { appId: 'A1', teamId: 'T1' },
      offerAnswers: [
        { cardId: 'card-declined', dismissed: true },
        { cardId: 'card-accepted', dismissed: true }
      ],
      chatSessionId: null,
      shareViewer: { ownerHomeSessionId: 'owner-home' }
    })
    expect(JSON.stringify(listed)).not.toMatch(/secret|U-OWNER|permissionMode|owner@example\.com/)
  })

  it('ends a removed account’s devices on that bot, and no one’s for a removed invite', async () => {
    let saved: Bot = makeTestBot({ id: 'bot-1', shares: [alice, bob] })
    const revokeBotShareDevices = vi.fn<BotShareDevices['revokeBotShareDevices']>(async () => true)
    const deps = {
      update: async (_botId: string, edit: (bot: Pick<Bot, 'shares'>) => Pick<Bot, 'shares'>) => {
        saved = { ...saved, ...edit(saved) }
        return saved
      },
      devices: { revokeBotShareDevices, mintBotShareOffer: vi.fn() },
      automations: { list: () => [], pause: async () => {} },
      onTeam: false
    }
    await removeBotShare(deps, 'bot-1', 'share-bob')
    expect(revokeBotShareDevices).not.toHaveBeenCalled()
    await removeBotShare(deps, 'bot-1', 'share-alice')
    expect(revokeBotShareDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')
    expect(saved.shares).toEqual([])

    // A device left behind by a failed pause would count again once they are invited as View only.
    const bot = { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat', home: 'acct-alice' } as const
    const pause = vi.fn(async (_ids: readonly string[]) => {})
    const running = {
      ...deps,
      automations: { list: () => [{ id: 'alice-1', enabled: true, bot }], pause }
    }
    revokeBotShareDevices.mockClear()
    saved = { ...saved, shares: [alice] }
    pause.mockRejectedValueOnce(new Error('pause failed'))
    await expect(removeBotShare(running, 'bot-1', 'share-alice')).rejects.toThrow('pause failed')
    expect(revokeBotShareDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')

    pause.mockClear()
    saved = { ...saved, shares: [alice] }
    revokeBotShareDevices.mockRejectedValueOnce(new Error('revoke failed'))
    await expect(removeBotShare(running, 'bot-1', 'share-alice')).rejects.toThrow('revoke failed')
    expect(pause).toHaveBeenCalledExactlyOnceWith(['alice-1'])
  })

  it.each<[string, string[]]>([
    ['shared by hand', ['alice-1', 'alice-from-slack']],
    ['on a team', ['alice-1', 'alice-from-slack', 'alice-from-github', 'alice-by-hand']],
    // Each was refused while they were View only, and would run again.
    ['View only', ['alice-1', 'alice-from-slack', 'alice-from-github', 'alice-by-hand']],
    ['only invited', ['alice-1', 'alice-from-slack', 'alice-from-github', 'alice-by-hand']],
    // By another address, so the invite never refused theirs.
    ['only invited, with full access', []]
  ])('pauses only the removed teammate’s automations: %s', async (how, paused) => {
    const bo: BotShare = { ...alice, shareId: 'share-bo', accountId: 'acct-bo', name: 'Bo' }
    const byHand: BotShare = { ...alice, shareId: 'share-home', email: 'alice@home.example' }
    const invite: BotShare = { ...bob, shareId: alice.shareId, email: alice.email }
    const kept = how === 'only invited, with full access' ? [byHand, bo] : [bo]
    const invited = how.startsWith('only invited')
    const lists =
      invited || how === 'View only'
        ? { shares: kept, viewOnlyShares: [invited ? invite : alice] }
        : { shares: [alice, bo] }
    let saved: Bot = makeTestBot({ id: 'bot-1', ...lists })
    const automation = (id: string, botId: string, home?: string, enabled = true) => ({
      id,
      enabled,
      bot: {
        botId,
        runsIn: 'new' as const,
        resultsTo: 'chat' as const,
        ...(home ? { home } : {})
      }
    })
    const aliceFromSlack = {
      botId: 'bot-1',
      runsIn: 'new',
      resultsTo: 'chat',
      isFor: {
        kind: 'person',
        source: 'slack',
        userId: 'U_ALICE',
        workspaceId: 'T1',
        viaAccount: 'acct-alice',
        role: 'member'
      }
    } as const satisfies AutomationBotTarget
    const { viaAccount, ...inSlack } = aliceFromSlack.isFor
    const automations = [
      automation('alice-1', 'bot-1', 'acct-alice'),
      { id: 'alice-from-slack', enabled: true, bot: aliceFromSlack },
      {
        id: 'alice-from-github',
        enabled: true,
        bot: { ...aliceFromSlack, isFor: { ...aliceFromSlack.isFor, source: 'github' as const } }
      },
      {
        id: 'alice-by-hand',
        enabled: true,
        bot: { ...aliceFromSlack, isFor: { ...inSlack, sharedAccount: viaAccount } }
      },
      automation('alice-paused', 'bot-1', 'acct-alice', false),
      automation('alice-other-bot', 'bot-2', 'acct-alice'),
      automation('bo-1', 'bot-1', 'acct-bo'),
      automation('owner-1', 'bot-1'),
      { id: 'old-project', enabled: true }
    ]
    const pause = vi.fn<(ids: readonly string[]) => void>()
    const update = async (_botId: string, edit: (bot: Bot) => Pick<Bot, 'shares'>) => {
      saved = { ...saved, ...edit(saved) }
      return saved
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the parts a removal uses.
    const runtime = {
      parts: {
        bots: {
          records: {
            list: () => [saved],
            update,
            shareRoles: {
              teamOf: () =>
                how === 'on a team' || invited
                  ? { people: [{ accountId: 'acct-alice', email: alice.email, role: 'member' }] }
                  : undefined,
              saveTeams: async () => {}
            }
          }
        },
        host: { botShareDevices: null },
        commands: {
          automations: {
            listForScope: () => ({ automations }),
            updateMany: async (changes: readonly { id: string }[]) => {
              pause(changes.map(({ id }) => id))
              return []
            }
          }
        },
        workspaceRemoval: { teammateWorkspaceEnding: { endUnshared: async () => {} } }
      }
    } as unknown as OrcaRuntimeService
    await endBotShare(runtime, 'bot-1', 'share-alice')
    expect(pause.mock.calls).toEqual(paused.length > 0 ? [[paused]] : [])
    expect(saved).toMatchObject({ shares: kept })
  })

  it('never puts an unnamed teammate’s email into Linear/Google asked-by text, Slack mirror posts, or agent prompts/memory', async () => {
    const unnamed: BotShare = {
      kind: 'account',
      shareId: 'share-carol',
      accountId: 'acct-carol',
      email: 'carol@example.com',
      addedAt: 1,
      acceptedAt: 2
    }
    const named: BotShare = {
      kind: 'account',
      shareId: 'share-dana',
      accountId: 'acct-dana',
      name: 'Dana',
      email: 'dana@example.com',
      addedAt: 1,
      acceptedAt: 2
    }
    const shared = makeTestBot({ id: 'bot-1', name: 'Scout', shares: [unnamed, named] })

    const turnOf = (askers: ReturnType<typeof botHomeActsFor>) => ({
      rootItemId: null,
      askers,
      askedBy: askers,
      request: null,
      actingOnRequestId: null,
      requestIds: [],
      wokenAt: null
    })

    // 1. Linear / Google "asked by" attribution (both Home and non-Home teammate chats).
    const homeAsk = botHomeActsFor(shared, { accountId: 'acct-carol' })
    const homeAskedBy = askedByLine({
      bot: shared,
      turn: turnOf(homeAsk),
      inConversation: false
    })
    expect(homeAskedBy).toBe('asked by acct-carol via Scout')
    expect(homeAskedBy).not.toContain('carol@example.com')

    const chatAsk = [
      botShareAsker(shared, { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-carol' })
    ]
    const chatAskedBy = askedByLine({
      bot: shared,
      turn: turnOf(chatAsk),
      inConversation: false
    })
    expect(chatAskedBy).toBe('asked by Teammate via Scout')
    expect(chatAskedBy).not.toContain('carol@example.com')

    // Named teammate keeps their display name.
    expect(
      askedByLine({
        bot: shared,
        turn: turnOf(botHomeActsFor(shared, { accountId: 'acct-dana' })),
        inConversation: false
      })
    ).toBe('asked by Dana via Scout')

    // 2. Agent prompt, memory journal, and item-change actor never carry the email.
    const promptLine = botTurnAskerLine(
      botTurnAudienceOf(homeAsk),
      botShareAskerOf(shared, 'acct-carol')
    )
    expect(promptLine).not.toContain('carol@example.com')
    expect(
      journalCloseLabel({
        actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        actsFor: homeAsk
      })
    ).not.toContain('carol@example.com')

    const actor = ownerActor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor reads caller, callerScope, and runtime.parts.bots.records only.
      {
        runtime: {
          parts: { bots: { records: { assertEnabled: () => {}, list: () => [shared] } } }
        },
        caller: { kind: 'paired-device', deviceId: 'dev-carol' },
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-carol' }
      } as never
    )
    expect(actor.person).toEqual({ accountId: 'acct-carol', name: 'Teammate' })

    // 3. Mirrored Slack post author uses pairedDeviceTypist -> typedByOf -> postSlackMirrorMessage.
    const dir = mkdtempSync(join(tmpdir(), 'bot-share-slack-mirror-'))
    const prevSwitch = process.env.ORCA_TEST_TEAM_SHARING
    process.env.ORCA_TEST_TEAM_SHARING = '1'
    try {
      const server = new OrcaRuntimeRpcServer({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: pairedDeviceTypist reads only runtime.parts.bots.records.list().
        runtime: {
          parts: {
            bots: {
              onBotsWritten: () => () => {},
              records: {
                list: () => [shared],
                shareRoles: { onAccessChanged: () => () => {}, endSignIns: () => {} }
              }
            },
            events: { mobileNotifications: { configureDismissalStore: () => {} } },
            host: { setHasPairedRemoteClients: () => {} },
            browser: { republishClientHostedBrowserRows: () => {} },
            sidebar: {},
            window: {}
          }
        } as never,
        userDataPath: dir
      })
      server['parts'].identity.load()
      const device = await server.getBotShareDevices()!.add({
        botId: 'bot-1',
        accountId: 'acct-carol',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
      })
      const typedBy = typedByOf({
        caller: { kind: 'paired-device', deviceId: device.deviceId },
        runtime: {
          parts: {
            host: {
              pairedDeviceAccount: (deviceId, claim) => server.pairedDeviceTypist(deviceId, claim)
            },
            bots: {}
          }
        }
      })
      const posted: unknown[] = []
      const res = await postSlackMirrorMessage(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: postSlackMirrorMessage calls only cloud.call for a text-only post.
          cloud: {
            cloudFeatures: () => new Set(['slack_mirror']),
            call: async (_path: string, body: unknown) => {
              posted.push(body)
              return { ok: true as const, status: 200, value: { ts: '1.0' } }
            }
          } as never,
          botId: 'bot-1',
          signal: new AbortController().signal,
          random: () => 0
        },
        {
          clientMessageId: 'msg-1',
          conversation: { source: 'slack', externalId: 'T1/C1/1.0' },
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'please check this' }],
            typedBy
          },
          orcaName: 'Scout'
        }
      )
      expect(res.ok).toBe(true)
      expect(posted).toHaveLength(1)
      expect(posted[0]).toMatchObject({
        author: {
          orcaName: 'Scout',
          typist: { kind: 'account', name: 'Teammate' }
        }
      })
      expect(JSON.stringify(posted[0])).not.toContain('carol@example.com')

      // Named teammate keeps their display name on mirrored Slack posts.
      const danaDevice = await server.getBotShareDevices()!.add({
        botId: 'bot-1',
        accountId: 'acct-dana',
        scope: 'runtime',
        devicePublicKeyB64: Buffer.from(nacl.sign.keyPair().publicKey).toString('base64')
      })
      expect(server.pairedDeviceTypist(danaDevice.deviceId)).toEqual({
        id: 'acct-dana',
        name: 'Dana'
      })
    } finally {
      if (prevSwitch === undefined) {
        delete process.env.ORCA_TEST_TEAM_SHARING
      } else {
        process.env.ORCA_TEST_TEAM_SHARING = prevSwitch
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
