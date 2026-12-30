import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { idleHomeRow } from '../../../src/shared/bots/chat-tree/bot-chat-tree-homes'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../src/shared/bots/sidebar/bot-sidebar-view'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { BOT_CHAT_TREE_READ_GAP_MS, type HostBotChatTrees } from './chat-tree/bot-chat-tree-reads'
import { hostBotFoldKey } from './host-bot-fold-key'
import type { ListedHostBots } from './host-bot-listing'
import { buildHostBotSections } from './host-bot-sections'
import { useHostBotChatTrees } from './chat-tree/use-host-bot-chat-trees'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

function listing(
  bots: { id: string; paused?: boolean; hasChatWorkspaceLinks?: boolean }[]
): ListedHostBots {
  return {
    kind: 'listed',
    hostId: 'local',
    hostLabel: 'Sample host',
    hideBotCreated: true,
    workspaceLineage: {},
    worktreeLineage: {},
    view: DEFAULT_BOT_SIDEBAR_VIEW,
    bots: bots.map((bot) => ({
      name: bot.id,
      folderWorkspaceId: `home-${bot.id}`,
      avatar: null,
      chatSessionId: null,
      paused: false,
      ...bot
    }))
  }
}

const opened = (...ids: string[]) => new Set(ids.map((id) => hostBotFoldKey('local', `home-${id}`)))

let client = createFakeRpcClient()
let renderer: ReactTestRenderer | undefined
let trees: HostBotChatTrees = new Map()
const hostCapabilities: string[] = []

type Inputs = { listings: ListedHostBots[]; opens: ReadonlySet<string>; pausedOpen: boolean }
function Probe(props: Inputs) {
  trees = useHostBotChatTrees({ client, hostCapabilities, ...props })
  return null
}

function render(props: Inputs) {
  act(() => {
    if (renderer) {
      renderer.update(createElement(Probe, props))
    } else {
      renderer = create(createElement(Probe, props))
    }
  })
}

const readBots = () => client.requests.map((request) => request.args[1])
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  client = createFakeRpcClient()
  vi.useRealTimers()
})

it('reads no folded bot without assignments, however many are listed', () => {
  const ids = Array.from({ length: 100 }, (_, index) => `bot-${index}`)
  render({ listings: [listing(ids.map((id) => ({ id })))], opens: opened(), pausedOpen: false })
  expect(readBots()).toEqual([])
})

it('reads a bot once it is opened on the phone', () => {
  const listings = [listing([{ id: 'a' }, { id: 'b' }, { id: 'c' }])]
  render({ listings, opens: opened(), pausedOpen: false })
  render({ listings, opens: opened('b'), pausedOpen: false })
  expect(readBots()).toEqual([{ botId: 'b' }])
})

it('reads an opened paused bot only while the Paused section is open', () => {
  const listings = [listing([{ id: 'p', paused: true }])]
  render({ listings, opens: opened('p'), pausedOpen: false })
  expect(readBots()).toEqual([])
  render({ listings, opens: opened('p'), pausedOpen: true })
  expect(readBots()).toEqual([{ botId: 'p' }])
})

const project: Worktree = {
  worktreeId: 'project',
  worktreeInstanceId: 'sample-root',
  status: 'working',
  repoId: 'sample',
  repo: 'sample',
  branch: 'sample',
  displayName: 'Sample project',
  path: '/sample/project',
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null
}
const home: Worktree = {
  ...project,
  worktreeId: 'folder:home-a',
  status: 'inactive',
  botHome: true,
  workspaceKind: 'folder-workspace'
}
const linked = listing([{ id: 'a', hasChatWorkspaceLinks: true }])
const unlinked = listing([{ id: 'a', hasChatWorkspaceLinks: false }])

function foldedRow(listed: ListedHostBots) {
  const { sections } = buildHostBotSections({
    rows: [home, project],
    listings: [listed],
    collapsedGroups: opened('a'),
    repoHostIdByRepoId: new Map(),
    search: '',
    drawRow: (row) => ({ row, view: {} }),
    pairedHostId: 'paired',
    chatTrees: trees,
    chatFolds: {},
    chatSteps: {},
    t: (_key, fallback) => fallback
  })
  const items = sections.flatMap((section) => section.data)
  expect(items.map(({ row }) => row.worktreeId)).toEqual(['folder:home-a'])
  return items[0]?.view.botFacts?.foldLive
}

async function answerTree(hasLink: boolean) {
  await act(async () => {
    client.requests.at(-1)?.resolve(
      rpcSuccess('sample', {
        chats: [
          {
            ...idleHomeRow('chat'),
            running: [],
            runningTotal: 0,
            finished: [],
            finishedTotal: 0,
            failedTotal: 0
          }
        ],
        workspaceChats: {},
        workspaceLinks: hasLink
          ? [{ chatId: 'chat', workspaceId: 'project', instanceId: 'sample-root' }]
          : []
      })
    )
  })
}

it('counts a working linked project on a cold folded start without drawing chat rows', async () => {
  render({ listings: [linked], opens: opened(), pausedOpen: false })
  await answerTree(true)
  expect(foldedRow(linked)).toBe('working')
})

it('removes a still-working project from a retained fold when its link disappears', async () => {
  vi.useFakeTimers()
  render({ listings: [linked], opens: opened('a'), pausedOpen: false })
  await answerTree(true)
  render({ listings: [linked], opens: opened(), pausedOpen: false })
  expect(foldedRow(linked)).toBe('working')
  await act(async () => {
    client.streams[0]?.emit({ type: 'botsChanged', botIds: ['a'], kinds: ['workspaceLinks'] })
    await vi.advanceTimersByTimeAsync(BOT_CHAT_TREE_READ_GAP_MS)
  })
  await answerTree(false)
  expect(foldedRow(linked)).toBeNull()
})

it('drops cached folded activity when a fresh listing reports the last assignment gone', async () => {
  render({ listings: [linked], opens: opened('a'), pausedOpen: false })
  await answerTree(true)
  render({ listings: [unlinked], opens: opened(), pausedOpen: false })
  expect(foldedRow(unlinked)).toBeNull()
})
