import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import type { BotShare } from '../../../shared/bots/bot-team-shares'
import { makeTestBot } from '../bot.test-fixture'
import { installOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import { hostOwnerName } from './bot-share-scoped-view'
import { botShareListedBots, removeBotShare, type BotShareDevices } from './bot-share-access'

const alice: BotShare = {
  kind: 'account',
  shareId: 'share-alice',
  accountId: 'acct-alice',
  name: 'Alice',
  email: 'alice@example.com',
  addedAt: 1
}
const bob: BotShare = { kind: 'invite', shareId: 'share-bob', email: 'bob@example.com', addedAt: 1 }

describe('teammate access from the share list', () => {
  it('lists a teammate the shared bot alone, never whom else it is shared with', () => {
    const shared = makeTestBot({ id: 'bot-1', shares: [alice, bob] })
    const other = makeTestBot({ id: 'bot-2', shares: [bob] })
    const listed = botShareListedBots([shared, other], { botId: 'bot-1', accountId: 'acct-alice' })
    expect(listed.map((bot) => bot.id)).toEqual(['bot-1'])
    expect(JSON.stringify(listed)).not.toMatch(/example\.com|share-alice|share-bob/)
  })

  it('names a teammate only those who joined, by name and never an email, the owner by name too', () => {
    const unnamed: BotShare = {
      kind: 'account',
      shareId: 'share-carol',
      accountId: 'acct-carol',
      email: 'carol@example.com',
      addedAt: 1,
      acceptedAt: 1
    }
    const pending: BotShare = {
      kind: 'account',
      shareId: 'share-dan',
      accountId: 'acct-dan',
      name: 'Dan',
      email: 'dan@example.com',
      addedAt: 1
    }
    const shared = makeTestBot({
      id: 'bot-1',
      chatSessionId: 'owner-home',
      shares: [{ ...alice, acceptedAt: 1, homeSessionId: 'alice-home' }, unnamed, pending]
    })
    const [listed] = botShareListedBots([shared], { botId: 'bot-1', accountId: 'acct-carol' }, null)
    expect(listed!.shareViewer).toEqual({
      accountId: 'acct-carol',
      ownerName: null,
      // So a view of the owner's workspace knows its Home tab.
      ownerHomeSessionId: 'owner-home',
      teammates: [
        { accountId: 'acct-alice', name: 'Alice', joined: true, homeSessionId: 'alice-home' },
        { accountId: 'acct-carol', name: '', joined: true }
      ]
    })
    expect(JSON.stringify(listed)).not.toMatch(/example\.com|acct-dan/)
  })

  it('names the owner to a teammate by name only, never by email', () => {
    const signedIn = (displayName: string | null) =>
      installOrcaServerSignIn(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner's name reads only status().
        {
          status: () => ({ state: 'signed-in', displayName, email: 'sam@example.com' }),
          dispose: () => {}
        } as never
      )
    signedIn(null)
    expect(hostOwnerName()).toBeNull()
    signedIn('Sam')
    expect(hostOwnerName()).toBe('Sam')
    installOrcaServerSignIn(null)
  })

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

  it('lists the acting person’s own read cursor and item marks, in a view of another teammate’s workspace too', () => {
    const shared = makeTestBot({
      id: 'bot-1',
      itemsSeen: 50,
      itemActivityMarks: { owner: { seen: 50 } },
      itemsSeenBy: { 'acct-alice': 7, 'acct-bob': 9 },
      itemActivityMarksBy: {
        'acct-alice': { alice: { seen: 7 } },
        'acct-bob': { bob: { seen: 9 } }
      }
    })
    const readState = (scope: Parameters<typeof botShareListedBots>[1]) => {
      const [listed] = botShareListedBots([shared], scope)
      return { itemsSeen: listed?.itemsSeen, itemActivityMarks: listed?.itemActivityMarks }
    }
    const alice = { itemsSeen: 7, itemActivityMarks: { alice: { seen: 7 } } }
    expect(readState({ botId: 'bot-1', accountId: 'acct-alice' })).toEqual(alice)
    // Alice viewing Bob's workspace acts as herself; the owner viewing it, as the owner.
    expect(
      readState({ botId: 'bot-1', accountId: 'acct-bob', viewedBy: { accountId: 'acct-alice' } })
    ).toEqual(alice)
    expect(readState({ botId: 'bot-1', accountId: 'acct-bob', viewedBy: 'owner' })).toEqual({
      itemsSeen: 50,
      itemActivityMarks: { owner: { seen: 50 } }
    })
    // A teammate with none yet reads an empty map: this host keeps marks.
    expect(readState({ botId: 'bot-1', accountId: 'acct-carol' })).toEqual({
      itemsSeen: undefined,
      itemActivityMarks: {}
    })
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
      automations: { list: () => [], pause: async () => {} }
    }
    await removeBotShare(deps, 'bot-1', 'share-bob')
    expect(revokeBotShareDevices).not.toHaveBeenCalled()
    await removeBotShare(deps, 'bot-1', 'share-alice')
    expect(revokeBotShareDevices).toHaveBeenCalledExactlyOnceWith('bot-1', 'acct-alice')
    expect(saved.shares).toEqual([])
  })

  it('pauses only the removed teammate’s automations on that bot, and keeps them', async () => {
    const bo: BotShare = { ...alice, shareId: 'share-bo', accountId: 'acct-bo', name: 'Bo' }
    let saved: Bot = makeTestBot({ id: 'bot-1', shares: [alice, bo] })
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
    const automations = [
      automation('alice-1', 'bot-1', 'acct-alice'),
      automation('alice-paused', 'bot-1', 'acct-alice', false),
      automation('alice-other-bot', 'bot-2', 'acct-alice'),
      automation('bo-1', 'bot-1', 'acct-bo'),
      automation('owner-1', 'bot-1'),
      { id: 'old-project', enabled: true }
    ]
    const pause = vi.fn(async (_ids: readonly string[]) => {})
    await removeBotShare(
      {
        update: async (_botId, edit) => {
          saved = { ...saved, ...edit(saved) }
          return saved
        },
        devices: null,
        automations: { list: () => automations, pause }
      },
      'bot-1',
      'share-alice'
    )
    expect(pause).toHaveBeenCalledExactlyOnceWith(['alice-1'])
    expect(saved.shares).toEqual([bo])
  })
})
