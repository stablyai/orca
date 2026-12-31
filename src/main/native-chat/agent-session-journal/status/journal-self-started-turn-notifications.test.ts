import { expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionAttentionAssistantMessage,
  type AgentSessionAttentionEdge
} from '#shared/agent-session/view/agent-session-attention'
import type { AgentChildWorkLivenessCandidate } from '#shared/agent-status/child-work/agent-status-child-work-liveness'
import type { MobileNotificationDispatchEvent } from '#shared/notifications/mobile-notification-events'
import { buildNotificationOptions } from '../../../notifications/notification-options'
import { createStructuredAttentionMobileDelivery } from '../../../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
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

it('carries a failed turn status reason to desktop and phone notifications while keeping switch-held limits silent', () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('chat','workspace','epoch',0,1)`)
    let sequence = 0
    let holdSwitch = false
    const write = (
      itemId: string,
      body: AgentJournalItemBody,
      options?: { turnItemId?: string; subagent?: true }
    ): void =>
      runJournalTransaction(db, () => {
        sequence += 1
        writeJournalDomainCurrentItem(db, target, {
          item: {
            itemId,
            sequence,
            revision: 1,
            observedAt: sequence,
            turnScope: options?.turnItemId
              ? { kind: 'turn', turnItemId: options.turnItemId }
              : { kind: 'thread' },
            ...(options?.subagent ? { agentId: 'sub-1', producerKind: 'agent' as const } : {}),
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
    const edges: Extract<AgentSessionAttentionEdge, { type: 'completion' }>[] = []
    const phoneEvents: MobileNotificationDispatchEvent[] = []
    const mobile = createStructuredAttentionMobileDelivery({
      readNotificationSettings: () => ({
        enabled: true,
        agentTaskComplete: true,
        agentNeedsInput: true,
        terminalBell: false,
        suppressWhenFocused: false,
        customSoundId: 'system',
        customSoundPath: null,
        customSoundVolume: 100,
        mutedNotificationSourceIds: [],
        notifyHiddenWorkspaces: true,
        dockUnreadBadge: false
      }),
      readWorkspaceLabels: () => ({ worktreeLabel: 'Fern' }),
      isMuted: () => false,
      readOrchestration: () => undefined,
      dispatch: (event) => phoneEvents.push(event),
      reconcile: () => {}
    })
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
      readChildWork: () => undefined,
      switchHoldsEnd: () => holdSwitch
    })
    feed.subscribe({
      id: 'alerts',
      emit: (event) => {
        if (event.type === 'completion') {
          edges.push(event)
        }
      }
    })
    const observe = (usageLimitCut?: { turnItemId: string; chain: number }) =>
      feed.observeProjection('chat', {
        epoch: 'epoch',
        sequence,
        state: readState(),
        ...(usageLimitCut ? { usageLimitCut } : {})
      })
    const desktopBody = (
      edge: Extract<AgentSessionAttentionEdge, { type: 'completion' }>,
      agentType: 'claude' | 'codex'
    ) =>
      buildNotificationOptions({
        source: 'agent-task-complete',
        surface: 'agent-session',
        worktreeLabel: 'Fern',
        agentType,
        agentState: 'done',
        agentTurnOutcome: 'failure',
        ...(edge.completion.failure ? { agentFailure: edge.completion.failure } : {})
      }).body

    // Baseline an initial settled turn so later transitions are live edges.
    write('user-0', message('user', 'Warm up'))
    write('turn-0', turn('turn-0', 'user-0'))
    observe()

    // Claude 5-hour session limit with a known reset: status lands before turn settlement.
    const sessionReset = Date.now() + 5 * 60_000
    const claudeLimit = agentSessionFailureFact('usageLimitReached', {
      usageLimit: {
        blockers: [{ provider: 'claude', scope: '5h', resetsAt: sessionReset }]
      }
    })
    write('user-1', message('user', 'Water the ferns'))
    write('turn-1', runningTurn('turn-1', 'user-1'))
    observe()
    write(
      'limit-1',
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(claudeLimit, { agentName: 'Claude', surface: 'row' })
      },
      { turnItemId: 'turn-1' }
    )
    write('turn-1', {
      kind: 'turn',
      turnId: 'turn-1',
      userItemId: 'user-1',
      state: 'completed',
      outcome: 'failure',
      completedAt: 10
    })
    observe()
    expect(edges).toHaveLength(1)
    expect(edges[0]!.completion.failure).toEqual(claudeLimit)
    const expectedClaudeBody = `Claude hit its session limit. It resets at ${formatUsageLimitResetClock(sessionReset)}.`
    expect(desktopBody(edges[0]!, 'claude')).toBe(expectedClaudeBody)
    mobile.deliver(edges[0]!, {
      sessionId: 'chat',
      workspaceId: 'workspace',
      agent: 'claude',
      status: 'idle',
      latestPrompt: 'Water the ferns',
      updatedAt: 10
    })
    expect(phoneEvents.at(-1)?.body).toBe(expectedClaudeBody)

    // Codex weekly limit, skipping a prior providerRetrying status row and a child status row.
    const weeklyReset = Date.now() + 3 * 24 * 60 * 60_000
    const codexLimit = agentSessionFailureFact('usageLimitReached', {
      usageLimit: {
        blockers: [{ provider: 'codex', scope: 'window', minutes: 10_080, resetsAt: weeklyReset }]
      }
    })
    write('user-2', message('user', 'Check weekly'))
    write('turn-2', runningTurn('turn-2', 'user-2'))
    observe()
    write(
      'retry-2',
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(agentSessionFailureFact('providerRetrying'), {
          agentName: 'Codex',
          surface: 'row'
        })
      },
      { turnItemId: 'turn-2' }
    )
    write(
      'limit-2',
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(codexLimit, { agentName: 'Codex', surface: 'row' })
      },
      { turnItemId: 'turn-2' }
    )
    write(
      'sub-fail-2',
      {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(agentSessionFailureFact('providerUnavailable'), {
          agentName: 'Codex',
          surface: 'row'
        })
      },
      { turnItemId: 'turn-2', subagent: true }
    )
    write('turn-2', {
      kind: 'turn',
      turnId: 'turn-2',
      userItemId: 'user-2',
      state: 'completed',
      outcome: 'failure',
      completedAt: 20
    })
    observe()
    expect(edges).toHaveLength(2)
    expect(desktopBody(edges[1]!, 'codex')).toBe(
      `Codex hit its weekly limit. It resets at ${formatUsageLimitResetClock(weeklyReset)}.`
    )

    // Non-limit failure survives a subsequent failed /compact command turn.
    const unavailable = agentSessionFailureFact('providerUnavailable')
    write('user-3', message('user', 'Run task'))
    write('turn-3', runningTurn('turn-3', 'user-3'))
    observe()
    write(
      'fail-3',
      {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(unavailable, { agentName: 'Claude', surface: 'row' })
      },
      { turnItemId: 'turn-3' }
    )
    write('turn-3', {
      kind: 'turn',
      turnId: 'turn-3',
      userItemId: 'user-3',
      state: 'completed',
      outcome: 'failure',
      completedAt: 30
    })
    write('compact-u', {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: '/compact' }],
      command: { name: 'compact' }
    })
    write('compact-t', {
      kind: 'turn',
      turnId: 'compact:1',
      userItemId: 'compact-u',
      state: 'completed',
      outcome: 'failure',
      completedAt: 31
    })
    write(
      'compact-fail',
      {
        kind: 'status',
        tone: 'error',
        ...agentSessionFailureWords(agentSessionFailureFact('compactionFailed'), {
          agentName: 'Claude',
          surface: 'row'
        })
      },
      { turnItemId: 'compact-t' }
    )
    observe()
    expect(edges).toHaveLength(3)
    expect(edges[2]!.completion.failure).toEqual(unavailable)
    expect(desktopBody(edges[2]!, 'claude')).toBe(
      "Claude couldn't respond because the service is busy. Pick another model, or wait a little and send again."
    )

    // A later self-started failed turn with no status row does not inherit turn-3's failure.
    write('turn-4', {
      kind: 'turn',
      turnId: 'turn-4',
      userItemId: 'turn-4',
      state: 'completed',
      outcome: 'failure',
      completedAt: 40
    })
    observe()
    expect(edges).toHaveLength(4)
    expect(edges[3]!.completion.failure).toBeUndefined()
    expect(desktopBody(edges[3]!, 'claude')).toBe('Claude failed.')

    // A usage-limit turn held for an automatic switch stays silent.
    holdSwitch = true
    write('user-5', message('user', 'Switch me'))
    write('turn-5', runningTurn('turn-5', 'user-5'))
    observe()
    write(
      'limit-5',
      {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(claudeLimit, { agentName: 'Claude', surface: 'row' })
      },
      { turnItemId: 'turn-5' }
    )
    write('turn-5', {
      kind: 'turn',
      turnId: 'turn-5',
      userItemId: 'user-5',
      state: 'completed',
      outcome: 'failure',
      completedAt: 50
    })
    observe({ turnItemId: 'turn-5', chain: 0 })
    expect(edges).toHaveLength(4)
    feed.clear()
  } finally {
    db.close()
  }
})
