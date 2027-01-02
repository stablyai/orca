import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionAttentionAssistantMessage,
  agentSessionAttentionNews,
  type AgentSessionAttentionEdge
} from '#shared/agent-session/view/agent-session-attention'
import type { AgentChildWorkLivenessCandidate } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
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
const runningTurn = (id: string, userItemId: string): AgentJournalItemBody => ({
  kind: 'turn',
  turnId: id,
  userItemId,
  state: 'running'
})
const message = (role: 'user' | 'assistant', text: string): AgentJournalItemBody => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }]
})

const toolCall = (callId: string): AgentJournalItemBody => ({
  kind: 'tool-call',
  callId,
  name: 'run',
  input: {},
  state: 'completed'
})

function openAlertedChat(db: Database) {
  let childWork: AgentChildWorkLivenessCandidate[] | undefined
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
          journal: { cursor: () => ({ epoch: 'epoch', sequence }), isClosed: false },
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
    reobserve: () => {},
    readStatusState: async () => readState(),
    readChildWork: () => childWork
  })
  feed.subscribe({
    id: 'alerts',
    emit: (event) => {
      if (event.type === 'completion') {
        edges.push(event)
      }
    }
  })
  const alertText = (mirroredReply?: string): string | undefined => {
    const state = readState()
    feed.observeProjection('chat', { epoch: 'epoch', sequence, state })
    const edge = edges.at(-1)
    const preview = mirroredReply ?? state.summary.lastAssistantMessage
    return edge && agentSessionAttentionAssistantMessage(edge, preview)
  }

  write('user-1', message('user', 'Check PRs'))
  write('turn-1', turn('turn-1', 'user-1'))
  write('reply-1', message('assistant', 'PR merged'), 'turn-1')
  alertText()

  return {
    write,
    readState,
    edges,
    feed,
    alertText,
    setChildWork: (next: typeof childWork): void => {
      childWork = next
    },
    close: () => feed.clear()
  }
}

it("never alerts a self-started turn with an earlier turn's reply", () => {
  const db = new Database(':memory:')
  try {
    const { write, readState, edges, alertText, close } = openAlertedChat(db)

    write('turn-2', turn('agent:2', 'turn-2'))
    write('tool-2', toolCall('call-2'), 'turn-2')
    expect(alertText()).toBeUndefined()
    expect(edges).toHaveLength(1)
    expect(readState().summary.lastAssistantMessage).toBe('PR merged')

    write('turn-3', turn('agent:3', 'turn-3'))
    write('reply-3', message('assistant', 'PR reviewed'), 'turn-3')
    expect(alertText('PR merged')).toBe('PR reviewed')
    expect(edges).toHaveLength(2)
    close()
  } finally {
    db.close()
  }
})

it('alerts once with a reply whose own turn end was held', () => {
  const db = new Database(':memory:')
  try {
    const { write, edges, alertText, setChildWork, close } = openAlertedChat(db)

    setChildWork([{ kind: 'monitor', state: 'working' }])
    write('turn-2', turn('agent:2', 'turn-2'))
    write('reply-2', message('assistant', 'CI green, merged'), 'turn-2')
    alertText()
    write('turn-3', turn('agent:3', 'turn-3'))
    write('tool-3', toolCall('call-3'), 'turn-3')
    alertText()
    expect(edges).toHaveLength(0)

    setChildWork(undefined)
    expect(alertText()).toBe('CI green, merged')
    expect(edges).toHaveLength(1)

    write('turn-4', turn('agent:4', 'turn-4'))
    write('tool-4', toolCall('call-4'), 'turn-4')
    expect(alertText()).toBeUndefined()
    expect(edges).toHaveLength(2)
    close()
  } finally {
    db.close()
  }
})

it('alerts with a reply whose turn end was never observed before the next turn ran', () => {
  const db = new Database(':memory:')
  try {
    const { write, edges, alertText, close } = openAlertedChat(db)

    write('turn-2', turn('agent:2', 'turn-2'))
    write('reply-2', message('assistant', 'CI green, merged'), 'turn-2')
    write('turn-3', runningTurn('agent:3', 'turn-3'))
    alertText()
    expect(edges).toHaveLength(0)

    write('turn-3', turn('agent:3', 'turn-3'))
    write('tool-3', toolCall('call-3'), 'turn-3')
    expect(alertText()).toBe('CI green, merged')
    expect(edges).toHaveLength(1)

    write('turn-4', turn('agent:4', 'turn-4'))
    write('tool-4', toolCall('call-4'), 'turn-4')
    expect(alertText()).toBeUndefined()
    expect(edges).toHaveLength(2)
    close()
  } finally {
    db.close()
  }
})

it('keeps a quiet follow-up on its own clock and names the reply unread is judged by', () => {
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
            observedAt:
              sequence === 3 ? 100 : sequence === 5 ? 200 : sequence === 7 ? 300 : sequence,
            turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })

    const completedTurn = (
      id: string,
      userItemId: string,
      completedAt: number
    ): AgentJournalItemBody => ({
      kind: 'turn',
      turnId: id,
      userItemId,
      state: 'completed',
      outcome: 'success',
      completedAt
    })

    write('user-1', message('user', 'Check status'))
    write('turn-1', completedTurn('turn-1', 'user-1', 100))
    write('reply-1', message('assistant', 'Old visible reply'), 'turn-1')
    write('turn-2', completedTurn('turn-2', 'turn-2', 200))
    write('reply-2', message('assistant', 'NO_REPLY'), 'turn-2')

    const afterFirstQuiet = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(afterFirstQuiet.quietAnswer).toBe(true)
    expect(afterFirstQuiet.summary.lastAssistantMessage).toBe('Old visible reply')
    expect(afterFirstQuiet.summary.statusStartedAt).toBe(200)
    expect(afterFirstQuiet.summary.attentionTurnAt).toBe(100)

    write('turn-3', completedTurn('turn-3', 'turn-3', 300))
    write('reply-3', message('assistant', 'NO_REPLY'), 'turn-3')

    const afterSecondQuiet = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(afterSecondQuiet.quietAnswer).toBe(true)
    expect(afterSecondQuiet.summary.lastAssistantMessage).toBe('Old visible reply')
    expect(afterSecondQuiet.summary.statusStartedAt).toBe(300)
    expect(afterSecondQuiet.summary.attentionTurnAt).toBe(100)

    write('visual-3', message('assistant', '::orca-visual{file="usage.html"}'), 'turn-3')
    write('reply-3b', message('assistant', 'NO_REPLY'), 'turn-3')

    const afterVisual = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(afterVisual.quietAnswer).toBe(true)
    expect(afterVisual.summary.statusStartedAt).toBe(300)
    expect(afterVisual.summary.attentionTurnAt).toBeUndefined()
  } finally {
    db.close()
  }
})

it('preserves a newer failed or interrupted turn clock after an earlier quiet turn', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,1)`)
    let sequence = 0
    const write = (
      itemId: string,
      body: AgentJournalItemBody,
      observedAt: number,
      turnItemId?: string
    ): void =>
      runJournalTransaction(db, () => {
        sequence += 1
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence,
            revision: 1,
            observedAt,
            turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' },
            body
          },
          hidden: false,
          ownerFence: 1
        })
      })

    write('user-1', message('user', 'Check status'), 50)
    write(
      'turn-1',
      {
        kind: 'turn',
        turnId: 'turn-1',
        userItemId: 'user-1',
        state: 'completed',
        outcome: 'success',
        completedAt: 100
      },
      100
    )
    write('reply-1', message('assistant', 'Old visible reply'), 100, 'turn-1')
    write(
      'turn-2',
      {
        kind: 'turn',
        turnId: 'turn-2',
        userItemId: 'turn-2',
        state: 'completed',
        outcome: 'success',
        completedAt: 200
      },
      200
    )
    write('reply-2', message('assistant', 'NO_REPLY'), 200, 'turn-2')
    write(
      'turn-3',
      {
        kind: 'turn',
        turnId: 'turn-3',
        userItemId: 'turn-3',
        state: 'completed',
        outcome: 'failure',
        completedAt: 300
      },
      300
    )

    const afterFailure = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(afterFailure.summary.turnOutcome).toBe('failure')
    expect(afterFailure.summary.statusStartedAt).toBe(300)
    expect(afterFailure.summary.attentionTurnAt).toBeUndefined()

    write(
      'turn-4',
      {
        kind: 'turn',
        turnId: 'turn-4',
        userItemId: 'turn-4',
        state: 'completed',
        outcome: 'success',
        completedAt: 350
      },
      350
    )
    write('reply-4', message('assistant', 'NO_REPLY'), 350, 'turn-4')

    const quietAfterFailure = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(quietAfterFailure.quietAnswer).toBe(true)
    expect(quietAfterFailure.summary.statusStartedAt).toBe(350)
    expect(quietAfterFailure.summary.attentionTurnAt).toBeUndefined()

    write(
      'turn-5',
      {
        kind: 'turn',
        turnId: 'turn-5',
        userItemId: 'turn-5',
        state: 'interrupted',
        completedAt: 400
      },
      400
    )

    const afterInterruption = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(afterInterruption.summary.turnOutcome).toBe('interruption')
    expect(afterInterruption.summary.statusStartedAt).toBe(400)
    expect(afterInterruption.summary.attentionTurnAt).toBeUndefined()
  } finally {
    db.close()
  }
})

it('previews the last answer, not the progress note of a turn that ended quietly', () => {
  const db = new Database(':memory:')
  try {
    const { write, close } = openAlertedChat(db)

    write('turn-2', turn('agent:2', 'turn-2'))
    write('note-2', message('assistant', 'Tidying up'), 'turn-2')
    write('tool-2', toolCall('call-2'), 'turn-2')
    write('quiet-2', message('assistant', 'NO_REPLY'), 'turn-2')
    const state = readJournalSqlStatusState(
      new JournalSqlStatusContext(new JournalSqlScope(db, 'chat', 'epoch')),
      1,
      undefined,
      true
    )
    expect(state.summary.lastAssistantMessage).toBe('PR merged')
    expect(state.quietAnswer).toBe(true)
    close()
  } finally {
    db.close()
  }
})

it("alerts a failed turn with its own reason, not another row's", () => {
  const db = new Database(':memory:')
  try {
    const { write, edges, alertText, close } = openAlertedChat(db)
    const failed = (kind: 'usageLimitReached' | 'backgroundTaskNotStopped') => ({
      kind: 'status' as const,
      ...agentSessionFailureWords(agentSessionFailureFact(kind), { surface: 'row' })
    })
    const end = (id: string, userItemId: string): AgentJournalItemBody => ({
      kind: 'turn',
      turnId: id,
      userItemId,
      state: 'completed',
      outcome: 'failure',
      completedAt: 2
    })
    write('user-2', message('user', 'Water the ferns'))
    write('limit', failed('usageLimitReached'), 'turn-2')
    write('stop-note', failed('backgroundTaskNotStopped'))
    write('turn-2', end('turn-2', 'user-2'))
    alertText()
    write('turn-3', end('turn-3', 'turn-3'))
    alertText()
    expect(
      edges.map((edge) => edge.type === 'completion' && edge.completion.failure?.kind)
    ).toEqual(['usageLimitReached', undefined])
    close()
  } finally {
    db.close()
  }
})

it('keeps a bot item question notice on the turn that asked, even when a provider reuses its id', () => {
  const db = new Database(':memory:')
  const { write, edges, feed, alertText, close } = openAlertedChat(db)
  try {
    const start = (id: string) => {
      write(id, runningTurn('same', id))
      alertText()
      return feed.captureQuestionNotice('chat')
    }
    start('turn-2')?.()
    write('reply', message('assistant', 'Waiting for your decision'), 'turn-2')
    write('turn-2', turn('same', 'turn-2'))
    alertText()
    const late = start('turn-3')
    late?.()
    write('turn-3', {
      kind: 'turn',
      turnId: 'same',
      userItemId: 'turn-3',
      state: 'completed',
      outcome: 'failure',
      completedAt: 2
    })
    alertText()
    start('turn-4')
    late?.()
    write('turn-4', turn('same', 'turn-4'))
    alertText()
    expect(edges.map(agentSessionAttentionNews)).toEqual([
      null,
      { agentState: 'done', outcome: 'failure' },
      { agentState: 'done', outcome: 'success' }
    ])
  } finally {
    close()
    db.close()
  }
})
