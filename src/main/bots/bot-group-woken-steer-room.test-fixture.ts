// A room whose member woke on its own (turn 1, no message opened it) after the room post
// `original` opened turn 0, with posts that steer into turn 1 or open it instead.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { BotGroup, BotGroupMessage } from '../../shared/bots/bot-group'
import { botGroupTurnChain } from '../../shared/bots/groups/bot-group-turn-chain.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { journalSubmission } from './bot-journal-submission.test-fixture'
import { runtimeBotGroups } from './bot-group-runtime'

export const STEER_SESSION = 'bot-group-member-scout'
const BOTS = [
  { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
  { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' }
]

export const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

export function wokenSteerRoom() {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-woken-steer-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime: OrcaRuntimeService = Object.assign(Object.create(null), {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => BOTS },
    notifyBotGroupsChanged: () => {}
  })
  const groups = runtimeBotGroups(runtime)
  const groupId = 'room-1'
  const group: BotGroup = {
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: STEER_SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' }
    ],
    replyMode: { kind: 'all' }
  }
  groups.store.put(group)
  /** A post with a turn for the member, stamping the sidebar row as a person's send does. */
  const post = (
    id: string,
    author: BotGroupMessage['author'] = { kind: 'owner' },
    root?: string
  ): BotGroupMessage => {
    const rootMessage = root ? groups.store.message(root) : null
    return groups.store.append(
      {
        id,
        groupId,
        author,
        text: `Post ${id}`,
        createdAt: 25,
        followUps: 'steer',
        ...(rootMessage
          ? { rootRequestId: rootMessage.id, rootSequence: rootMessage.sequence }
          : {}),
        turns: [
          {
            operationId: id,
            botId: 'bot-0',
            botName: 'Scout',
            avatar: null,
            agent: 'claude',
            sessionId: STEER_SESSION
          }
        ]
      },
      new Map(),
      (stored) => stored.text
    )
  }
  post('original')
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  /** A person's Stop through the post `id`, for the member. */
  const stopThrough = (id: string) =>
    groups.store.put({
      ...group,
      members: group.members.map((member) =>
        member.sessionId === STEER_SESSION
          ? { ...member, stoppedThroughSequence: groups.store.message(id)!.sequence }
          : member
      )
    })
  return { groups, store: groups.store, groupId, post, restart, stopThrough }
}

/** The member's chat: turn 0 opened by `original`, turn 1 opened by `opener` (none: it woke on its
 *  own) with `steps`, then each of `steers` accepted into turn 1: its prompt row and its `after`. */
export function steeredTurnChat(
  steps: AgentJournalItemBody[],
  steers: { post: string; after?: AgentJournalItemBody[] }[],
  opener: string | null = null
) {
  const chain = botGroupTurnChain(['original', opener])
  const items: AgentJournalRenderItem[] = [...chain.items]
  const row = (itemId: string, body: AgentJournalItemBody) =>
    items.push({
      itemId,
      sequence: items.length + 1,
      revision: 1,
      observedAt: 30,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body
    })
  steps.forEach((body, at) => row(`turn-1-step-${at}`, body))
  const submissions: AgentJournalSubmission[] = [...chain.submissions]
  for (const { post, after = [] } of steers) {
    submissions.push(
      journalSubmission({
        clientMessageId: post,
        answeredInTurn: { turnItemId: 'turn-1', via: 'steer' }
      })
    )
    row(agentJournalSubmissionKey(post), {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: post }]
    })
    after.forEach((body, at) => row(`turn-1-${post}-${at}`, body))
  }
  return { snapshot: { items, submissions } }
}
