import { afterEach, describe, expect, it } from 'vitest'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { findBotForChat, findBotForChatTab, isBotChatTab } from '../workspaces/bot-workspace'
import { homeBotLookupFor } from './bot-home-tab-order'

const HOME = 'folder:home'
const PAIRED: ExecutionHostId = 'runtime:env-1'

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

// The same workspace id on two hosts, each with its own Home.
const local = makeTestBot({
  id: 'local-bot',
  folderWorkspaceId: 'home',
  chatSessionId: 'local-chat'
})
// A host's listing stamps its bots with that host, as the catalog does.
const paired = stampBotHost(
  PAIRED,
  makeTestBot({ id: 'paired-bot', folderWorkspaceId: 'home', chatSessionId: 'paired-chat' })
)
const owned = (): boolean => true
const unproven = (): boolean => false
// In either catalog order.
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

  it("gives a chat transcript's rows the bot on the chat's host", () => {
    const owner = { sessionId: 's', worktreeId: HOME }
    const onPaired = { ...owner, target: { kind: 'environment', environmentId: 'env-1' } } as const
    expect(findBotForChat([local, paired], onPaired)).toBe(paired)
    expect(findBotForChat([paired, local], { ...owner, target: { kind: 'local' } })).toBe(local)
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
