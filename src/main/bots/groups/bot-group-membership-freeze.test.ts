import { expect, it, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalOperationWindowAnchors } from '../../native-chat/agent-session-journal/operation-window/journal-domain-operation-window'
import { indexBotGroupTurnStretches } from '../../../shared/bots/groups/bot-group-journal'
import { frozenBotGroupTurnItems } from './bot-group-frozen-turn-items'
import { removeBotFromGroups } from './bot-group-membership'
import { room as recoveryRoom, setup } from './bot-group-recovery.test-fixture'
import { groupTurnSnapshot } from '../chats/bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: async () => ({ operationWindow: journal })
  })
}))
vi.mock('../chats/bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

const SCOUT = 'bot-group-member-scout'
const BOB = 'bot-group-member-bob'
const MEMBER = { avatar: null, agent: 'claude' } as const
const TURN_COUNT = 40
// The member's turns together pass the reader's reply limit; this many fit one reply.
const TURNS_PER_REPLY = 8

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

function room() {
  const { groups, store } = setup()
  store.put({
    ...recoveryRoom('room-1'),
    members: [
      { botId: 'bot-0', sessionId: SCOUT },
      { botId: 'bot-1', sessionId: BOB }
    ]
  })
  return groups
}

it('removes a member whose room turns together pass one journal reply', async () => {
  const groups = room()
  const operationIds = Array.from({ length: TURN_COUNT }, (_, index) => `post-${index}`)
  for (const id of operationIds) {
    groups.store.append({
      id,
      groupId: 'room-1',
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [
        { ...MEMBER, botId: 'bot-0', botName: 'Scout', sessionId: SCOUT, operationId: id },
        { ...MEMBER, botId: 'bot-1', botName: 'Bob', sessionId: BOB, operationId: `${id}-bob` }
      ]
    })
  }
  const snapshot = (id: string) => groupTurnSnapshot(id, 'success', say(`Done with ${id}`))
  journal.mockImplementation(async (anchors: JournalOperationWindowAnchors) => {
    const anchored = (anchors.operationIds ?? []).map((id) => operationIds.indexOf(id))
    const first = Math.min(...anchored)
    // Without its turns' end, a window runs on to the chat's head.
    const last = anchors.throughAnchoredTurns ? Math.max(...anchored) : TURN_COUNT - 1
    if (last - first + 1 > TURNS_PER_REPLY) {
      throw new Error('journal operation window (81988846 bytes after cutting) exceeds 67108864')
    }
    const held = operationIds.slice(first, last + 1).map(snapshot)
    return {
      snapshot: {
        items: held.flatMap((turn) => turn.items),
        submissions: held.flatMap((turn) => turn.submissions)
      }
    }
  })

  await removeBotFromGroups(groups, 'bot-0')

  const group = groups.store.get('room-1')
  expect(group).toMatchObject({ revision: 2, members: [{ botId: 'bot-1', sessionId: BOB }] })
  expect(group.formerSessionIds).toEqual([SCOUT])
  expect(journal).toHaveBeenCalledTimes(TURN_COUNT)
  for (const [anchors] of journal.mock.calls) {
    expect(anchors).toMatchObject({
      throughAnchoredTurns: true,
      anchorsOnly: true,
      withoutToolOutput: true
    })
  }
  for (const id of operationIds) {
    const [scout, bob] = groups.store.message(id)?.turns ?? []
    expect(scout).toMatchObject({
      revoked: true,
      frozenItems: frozenBotGroupTurnItems(indexBotGroupTurnStretches(snapshot(id))(id).items)
    })
    expect(bob?.revoked).toBeUndefined()
    expect(bob?.frozenItems).toBeUndefined()
  }
})
