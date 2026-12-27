import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionAttentionAssistantMessage,
  type AgentSessionAttentionEdge
} from '#shared/agent-session/view/agent-session-attention'
import Database from '../../../sqlite/sync-database'
import { StructuredAgentSessionTurnCompletionFeed } from '../../agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { runJournalTransaction } from '../database/journal-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlStatusState } from './journal-sql-status-state'

const target = { sessionId: 'chat', epoch: 'epoch' }

const turn = (id: string, userItemId: string): AgentJournalItemBody => ({
  kind: 'turn',
  turnId: id,
  userItemId,
  state: 'completed',
  outcome: 'success',
  completedAt: 1
})
const message = (role: 'user' | 'assistant', text: string): AgentJournalItemBody => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

it("never alerts a self-started turn with an earlier turn's reply", () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,1)`)
    let sequence = 0
    const write = (itemId: string, body: AgentJournalItemBody, turnItemId?: string): void =>
      runJournalTransaction(db, () => {
        sequence += 1
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence,
            revision: 1,
            observedAt: sequence,
            turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })
    const readState = () =>
      readJournalSqlStatusState(
        new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
        1
      )
    const edges: AgentSessionAttentionEdge[] = []
    const feed = new StructuredAgentSessionTurnCompletionFeed({
      sessions: new Map([
        [
          'chat',
          {
            journal: { cursor: () => ({ epoch: 'epoch', sequence }) },
            params: {
              location: {
                executionHostId: 'local',
                workspaceId: 'workspace',
                workspaceKind: 'git-worktree',
                wslDistro: null
              }
            }
          }
        ]
      ]),
      now: () => 1,
      readStatusState: async () => readState(),
      readChildWork: () => undefined
    })
    feed.subscribe({
      id: 'alerts',
      emit: (event) => {
        if (event.type === 'completion') {
          edges.push(event)
        }
      }
    })
    const alertText = (): string | undefined => {
      const state = readState()
      feed.observeProjection('chat', { epoch: 'epoch', sequence, state })
      const edge = edges.at(-1)
      return edge && agentSessionAttentionAssistantMessage(edge, state.summary.lastAssistantMessage)
    }

    write('user-1', message('user', 'Check PRs'))
    write('turn-1', turn('turn-1', 'user-1'))
    write('reply-1', message('assistant', 'PR merged'), 'turn-1')
    alertText()

    write('turn-2', turn('agent:2', 'turn-2'))
    write(
      'tool-2',
      { kind: 'tool-call', callId: 'call', name: 'run', input: {}, state: 'completed' },
      'turn-2'
    )
    expect(alertText()).toBeUndefined()
    expect(edges).toHaveLength(1)
    expect(readState().summary.lastAssistantMessage).toBe('PR merged')

    write('turn-3', turn('agent:3', 'turn-3'))
    write('reply-3', message('assistant', 'PR reviewed'), 'turn-3')
    expect(alertText()).toBe('PR reviewed')
    expect(edges).toHaveLength(2)
    feed.clear()
  } finally {
    db.close()
  }
})
