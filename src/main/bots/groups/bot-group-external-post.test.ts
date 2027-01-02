import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botGroupContext, type BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupPeerLine } from '#shared/bots/groups/bot-group-peer-line'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { LOCAL_CLI_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import { assertBotGroupOwner } from '../../runtime/rpc/methods/bots/groups/bot-groups'
import { postExternalGroupMessage } from './bot-group-external-post'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'

const POST = {
  groupId: 'room-1',
  messageId: '00000000-0000-4000-8000-000000000001',
  name: 'Claude team',
  text: 'Draft 4 is ready'
}

let orchestration: OrchestrationDb
beforeEach(() => {
  orchestration = new OrchestrationDb(':memory:')
})
afterEach(() => orchestration.close())

function room(externalPosts?: true): BotGroupRuntime {
  const store = new BotGroupStore(orchestration)
  const group: BotGroup = {
    id: 'room-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: 'release',
    folderWorkspaceId: 'home-1',
    createdAt: 1,
    members: [{ botId: 'bot-0', sessionId: 'bot-group-member-scout' }],
    replyMode: { kind: 'all' },
    ...(externalPosts ? { externalPosts } : {})
  }
  store.put(group)
  const runtime = {
    parts: { sidebar: { sidebarFacts: { sortStamps: { noteWorkspaceNews: vi.fn() } } } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a post reads only the store, the queue, `changed` and the sidebar facts.
  return { store, runtime, queues: new Map(), changed: () => {} } as unknown as BotGroupRuntime
}

it('refuses a room whose owner did not allow it, and the CLI cannot act as the owner', async () => {
  const groups = room()
  await expect(postExternalGroupMessage(groups, POST)).rejects.toThrow('does not take posts')
  expect(groups.store.roomMessages('room-1', undefined)).toEqual([])
  expect(() => assertBotGroupOwner({ caller: LOCAL_CLI_RPC_CALLER })).toThrow()
})

it('shows one marked line that is never the owner, a member or a turn', async () => {
  const groups = room(true)
  const post = await postExternalGroupMessage(groups, POST)
  await postExternalGroupMessage(groups, POST)
  const stored = groups.store.roomMessages('room-1', undefined)
  expect(stored).toHaveLength(1)
  expect(post.turns).toEqual([])
  expect(isBotGroupPersonPost(post)).toBe(false)
  expect(botGroupRoomTimeline(stored).map(botGroupPeerLine)).toEqual([
    { kind: 'external', name: 'Claude team', text: 'Draft 4 is ready' }
  ])
  expect(
    JSON.parse(
      botGroupContext(stored, new Map(), { botId: 'bot-0', sessionId: 'bot-group-member-scout' })
    )
  ).toEqual([
    { author: { kind: 'outside program', name: 'Claude team' }, text: 'Draft 4 is ready' }
  ])
})
