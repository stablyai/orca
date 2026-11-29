import { afterEach, describe, expect, it } from 'vitest'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { findBotForChatTab, isBotChatTab } from './bot-workspace'
import { displayedTabOrder, homeBotLookupFor } from './bot-home-tab-order'
import { botHomeTabMove } from './bot-home-tab-placement'

const HOME = 'folder:home'
const PAIRED: ExecutionHostId = 'runtime:env-1'

function bot(id: string, hostId: ExecutionHostId): Bot {
  return stampBotHost(hostId, {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: 'home',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `${id}-chat`,
    createdAt: 0,
    updatedAt: 0
  })
}

function chat(id: string, entityId: string, executionHostId?: ExecutionHostId): Tab {
  return {
    id,
    entityId,
    groupId: 'group',
    worktreeId: HOME,
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    ...(executionHostId ? { executionHostId } : {})
  }
}

const local = bot('local-bot', 'local')
const paired = bot('paired-bot', PAIRED)
const owned = (): boolean => true
const unproven = (): boolean => false
// The same workspace id on two hosts, in either catalog order.
const catalogs = [
  [local, paired],
  [paired, local]
]

// One rule names a chat tab's bot everywhere: the bot on the tab's own host, and for a tab saved without a
// host the local bot only once this app's records own the workspace.
describe("a chat tab's bot", () => {
  it('gives a chat saved without a host to the local bot only once this app owns the workspace', () => {
    for (const bots of catalogs) {
      expect(findBotForChatTab(bots, HOME, undefined, owned)).toBe(local)
      expect(findBotForChatTab(bots, HOME, undefined, unproven)).toBeNull()
      // The tab bar's pinned slot and the order shortcuts and side closes count ask the same.
      expect(homeBotLookupFor(bots, HOME, owned)?.(undefined)).toBe(local)
      expect(homeBotLookupFor(bots, HOME, unproven)?.(undefined)).toBeNull()
      expect(homeBotLookupFor(bots, HOME)?.(undefined)).toBeNull()
    }
    // Another host's bot never claims it, even where this app owns the workspace.
    expect(findBotForChatTab([paired], HOME, undefined, owned)).toBeNull()
  })

  it("gives a chat stamped with a host to that host's bot alone", () => {
    for (const bots of catalogs) {
      expect(findBotForChatTab(bots, HOME, PAIRED, unproven)).toBe(paired)
      expect(findBotForChatTab(bots, HOME, 'local', unproven)).toBe(local)
      expect(homeBotLookupFor(bots, HOME)?.(PAIRED)).toBe(paired)
    }
  })

  it('leads the drawn order with a hostless Home only once this app owns the workspace', () => {
    const tabs = [chat('a', 'a-chat'), chat('home', local.chatSessionId!)]
    for (const bots of catalogs) {
      expect(
        displayedTabOrder(['a', 'home'], tabs, HOME, homeBotLookupFor(bots, HOME, owned))
      ).toEqual(['home', 'a'])
      expect(
        displayedTabOrder(['a', 'home'], tabs, HOME, homeBotLookupFor(bots, HOME, unproven))
      ).toEqual(['a', 'home'])
    }
  })
})

describe('the close gate', () => {
  afterEach(() => {
    setBotHostListing({ hosts: [], updateNeeded: [] })
  })

  // A catalog listing both hosts, local first, as the app lists them.
  function publish(): void {
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: PAIRED, state: 'live' }
      ],
      updateNeeded: []
    })
    publishBots([local], { threadReplies: false, webhooks: false }, 'local')
    publishBots([paired], { threadReplies: false, webhooks: false }, PAIRED)
  }

  const ownRecords = {
    repos: [],
    projectGroups: [],
    folderWorkspaces: [makeFolderWorkspace({ id: 'home' })]
  }
  const noRecords = { repos: [], projectGroups: [], folderWorkspaces: [] }

  it('keeps a hostless Home open only where the row locks it: once this app owns the workspace', () => {
    publish()
    const home = chat('home', local.chatSessionId!)
    expect(isBotChatTab(home, ownRecords)).toBe(true)
    expect(isBotChatTab(home, noRecords)).toBe(false)
  })

  it("keeps the second host's Home open though the first bot listed shares its workspace id", () => {
    publish()
    expect(isBotChatTab(chat('home', paired.chatSessionId!, PAIRED), noRecords)).toBe(true)
    // Its session on the wrong host is no Home.
    expect(isBotChatTab(chat('home', paired.chatSessionId!, 'local'), noRecords)).toBe(false)
  })
})

describe("placing another host's Home", () => {
  const state = (tabs: Tab[]) => ({
    unifiedTabsByWorktree: { [HOME]: tabs },
    groupsByWorktree: {
      [HOME]: [
        {
          id: 'group',
          worktreeId: HOME,
          activeTabId: tabs[0]?.id ?? null,
          tabOrder: ['a', ...tabs.filter((tab) => tab.id !== 'a').map((tab) => tab.id)]
        }
      ]
    },
    layoutByWorktree: {}
  })

  it('moves only a tab stamped with that host, never one saved without a host or on another', () => {
    const a = chat('a', 'a-chat', PAIRED)
    expect(
      botHomeTabMove(state([a, chat('home', paired.chatSessionId!, PAIRED)]), HOME, paired)
    ).toEqual({
      kind: 'order',
      groupId: 'group',
      tabOrder: ['home', 'a']
    })
    expect(botHomeTabMove(state([a, chat('home', paired.chatSessionId!)]), HOME, paired)).toBeNull()
    expect(
      botHomeTabMove(state([a, chat('home', paired.chatSessionId!, 'local')]), HOME, paired)
    ).toBeNull()
  })
})
