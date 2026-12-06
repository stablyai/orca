import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { completedGroupReplies } from './bot-group-completed-replies'
import { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { journalSubmission } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
vi.mock('./bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal })
  })
}))

const SESSION = 'bot-group-member-scout'
const TURN = {
  botId: 'bot-0',
  botName: 'Scout',
  avatar: null,
  agent: 'claude',
  sessionId: SESSION
} as const

const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const tool: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: {},
  state: 'completed'
}

function snapshot(
  id: string,
  outcome: 'success' | 'failure' | undefined,
  ...steps: AgentJournalItemBody[]
) {
  const userItemId = `${id}-prompt`
  const bodies: AgentJournalItemBody[] = [
    { kind: 'turn', state: 'completed', turnId: id, userItemId, completedAt: 20, outcome },
    { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the item' }] },
    ...steps
  ]
  const items: AgentJournalRenderItem[] = bodies.map((body, sequence) => ({
    itemId: sequence === 0 ? id : sequence === 1 ? userItemId : `${id}-${sequence}`,
    revision: 1,
    sequence,
    observedAt: 20,
    turnScope: { kind: 'turn', turnItemId: id },
    body
  }))
  return {
    items,
    submissions: [journalSubmission({ clientMessageId: id, providerItemId: userItemId })]
  }
}

it('publishes final room prose while keeping legacy archived answers in context', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-final-reply-'))
  const db = new OrchestrationDb(join(directory, 'orchestration.db'))
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime = {
    getOrchestrationDb: () => db,
    bots: {
      assertEnabled: () => {},
      list: () => [
        { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
        { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' }
      ]
    },
    notifyBotGroupsChanged: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settlement and history only use these runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  const { store } = groups
  const groupId = 'room-1'
  store.put({
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' }
    ],
    replyMode: { kind: 'all' }
  })
  const append = (id: string) =>
    store.append({
      id,
      groupId,
      author: { kind: 'owner' },
      text: 'Check the item',
      createdAt: 0,
      turns: [{ ...TURN, operationId: id }]
    })
  const cases = [
    { id: 'answer', outcome: 'success', steps: [say('@Bob let me check'), tool, say('done')] },
    { id: 'failed', outcome: 'failure', steps: [say('Partial answer')] },
    { id: 'tool-only', outcome: 'success', steps: [say('Looking'), tool] }
  ] as const
  for (const { id, outcome, steps } of cases) {
    append(id)
    journal.mockResolvedValueOnce({ snapshot: snapshot(id, outcome, ...steps) })
    await noteBotGroupMemberReply(groups.runtime, SESSION, id)
  }
  expect(store.messages(groupId).some(({ mentioned }) => mentioned)).toBe(false)
  expect(cases.map(({ id }) => store.message(id)?.turns[0]?.reply)).toEqual(['done', null, null])

  const owner = append('owner')
  const wake = append('wake')
  store.update({ ...owner, turns: [{ ...owner.turns[0]!, operationId: 'owner' }] })
  store.update({ ...wake, turns: [{ ...wake.turns[0]!, operationId: 'wake' }] })
  journal.mockResolvedValueOnce({
    snapshot: {
      items: [
        {
          itemId: 'owner-prompt',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text: 'Check the item' }]
          }
        },
        {
          itemId: 'owner-turn',
          revision: 1,
          sequence: 2,
          observedAt: 2,
          body: {
            kind: 'turn',
            turnId: 'owner-turn',
            userItemId: 'owner-prompt',
            state: 'completed',
            completedAt: 20
          }
        },
        {
          itemId: 'owner-answer',
          revision: 1,
          sequence: 3,
          observedAt: 3,
          turnScope: { kind: 'turn', turnItemId: 'owner-turn' },
          body: say('done')
        },
        {
          itemId: 'wake-prompt',
          revision: 1,
          sequence: 4,
          observedAt: 4,
          turnScope: { kind: 'turn', turnItemId: 'owner-turn' },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Changed' }] }
        }
      ],
      submissions: [
        journalSubmission({ clientMessageId: 'owner', providerItemId: 'owner-prompt' }),
        journalSubmission({
          clientMessageId: 'wake',
          answeredInTurn: { turnItemId: 'owner-turn', via: 'start' }
        })
      ]
    }
  })
  await completedGroupReplies(groups, [store.message('owner')!, store.message('wake')!])
  expect(store.message('owner')?.turns[0]?.reply).toBe('done')
  expect(store.message('wake')?.turns[0]?.reply).toBeNull()
  const readsAfterSettlement = journal.mock.calls.length
  await completedGroupReplies(groups, [store.message('owner')!, store.message('wake')!])
  expect(journal).toHaveBeenCalledTimes(readsAfterSettlement)

  const legacy = append('legacy')
  const frozen = indexFrozenBotGroupJournal(snapshot('legacy', undefined, say('Archived answer.')))
  store.update({
    ...legacy,
    turns: [{ ...legacy.turns[0]!, revoked: true, frozenItems: frozen('legacy') }]
  })
  expect(await completedGroupReplies(groups, [store.message('legacy')!])).toEqual(
    new Map([['legacy', 'Archived answer.']])
  )
})
