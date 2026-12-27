import { describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { runJournalTransaction } from '../database/journal-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlStatusState } from './journal-sql-status-state'
import { withHostTurnEnd } from '../../agent-session-wire/observations/structured-agent-session-turn-end-policy'
import { StructuredAgentSessionTurnCompletionFeed } from '../../agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { createStructuredAttentionMobileDelivery } from '../../../runtime/agent-session/lifecycle/structured-agent-session-mobile-attention'
import { getDefaultNotificationSettings } from '#shared/notifications/notification-settings-defaults'
import type { MobileNotificationDispatchEvent } from '../../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'

const SESSION_ID = 'session-1'
const EPOCH = 'epoch-1'
const WORKSPACE_ID = 'repo-1::wt-1'
const AT = 1_799_000_000_000

function createHarness() {
  const db = new Database(':memory:')
  migrateJournalDomainSchema(db)
  db.exec(
    `INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
     VALUES('${SESSION_ID}','${WORKSPACE_ID}','${EPOCH}',0,1)`
  )

  let seq = 0
  let nextOrdinal = 0
  const written = new Map<
    string,
    {
      item: {
        itemId: string
        sequence: number
        revision: number
        observedAt: number
        turnScope: { kind: 'thread' } | { kind: 'turn'; turnItemId: string }
        body: AgentJournalItemBody
      }
      ordinal: number
      hidden: boolean
    }
  >()
  const delivered: MobileNotificationDispatchEvent[] = []
  let latestSummary: AgentSessionStatusSummary | undefined

  const mobileDelivery = createStructuredAttentionMobileDelivery({
    readNotificationSettings: () => getDefaultNotificationSettings(),
    readWorkspaceLabels: () => ({ repoLabel: 'orca', worktreeLabel: 'main' }),
    isMuted: () => false,
    readOrchestration: () => undefined,
    dispatch: (event) => delivered.push(event),
    reconcile: () => {},
    now: () => AT
  })

  const feed = new StructuredAgentSessionTurnCompletionFeed({
    sessions: new Map([
      [
        SESSION_ID,
        {
          journal: { cursor: () => ({ epoch: EPOCH, sequence: seq }) },
          params: {
            location: {
              executionHostId: 'local',
              workspaceId: WORKSPACE_ID,
              workspaceKind: 'git-worktree',
              wslDistro: null
            }
          }
        }
      ]
    ]),
    now: () => AT,
    readStatusState: async () => readState(),
    readChildWork: () => undefined
  })

  feed.subscribe({
    id: 'mobile-delivery',
    userNotifications: true,
    includePrompts: true,
    emit: (event) => {
      if (event.type !== 'end') {
        mobileDelivery.deliver(event, latestSummary)
      }
    }
  })

  function writeItems(
    entries: {
      itemId: string
      body: AgentJournalItemBody
      turnItemId?: string
      revision?: number
    }[]
  ) {
    runJournalTransaction(db, () => {
      for (const entry of entries) {
        seq += 1
        const previous = written.get(entry.itemId)
        const ordinal = previous ? previous.ordinal : ++nextOrdinal
        const item = {
          itemId: entry.itemId,
          sequence: previous ? previous.item.sequence : seq,
          revision: entry.revision ?? 1,
          observedAt: previous ? previous.item.observedAt : AT + seq,
          turnScope: entry.turnItemId
            ? ({ kind: 'turn', turnItemId: entry.turnItemId } as const)
            : ({ kind: 'thread' } as const),
          body: entry.body
        }
        writeJournalDomainCurrentItem(
          db,
          { sessionId: SESSION_ID, epoch: EPOCH },
          {
            item,
            previous,
            ordinal,
            writtenSequence: seq,
            hidden: false,
            ownerFence: 1
          }
        )
        written.set(entry.itemId, { item, ordinal, hidden: false })
      }
      db.prepare(
        `UPDATE journal_chat_state SET last_sequence=? WHERE session_id=? AND epoch=?`
      ).run(seq, SESSION_ID, EPOCH)
    })
  }

  function readState() {
    const context = new JournalSqlStatusContext(new JournalSqlScope(db, SESSION_ID, EPOCH))
    return withHostTurnEnd(readJournalSqlStatusState(context, 1))
  }

  function observe(options?: { historical?: boolean }) {
    const state = readState()
    latestSummary = {
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      agent: 'antigravity',
      hostExecutionOwned: true,
      updatedAt: AT + seq,
      ...state.summary
    }
    feed.observeProjection(SESSION_ID, { epoch: EPOCH, sequence: seq, state }, options)
    return state
  }

  return {
    writeItems,
    observe,
    delivered,
    dispose: () => {
      feed.clear()
      db.close()
    }
  }
}

describe('self-started turn completion notifications', () => {
  it('silences no-work wake turns and prevents stale reply replay when a tool-running wake turn writes no prose', () => {
    const h = createHarness()
    try {
      // Turn 1: user turn finishes with a substantive assistant reply (baseline).
      h.writeItems([
        {
          itemId: 'user-1',
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check PRs' }] }
        },
        {
          itemId: 'turn-1',
          body: {
            kind: 'turn',
            turnId: 'turn-1',
            userItemId: 'user-1',
            state: 'completed',
            outcome: 'success',
            startedAt: AT,
            completedAt: AT + 10
          }
        },
        {
          itemId: 'assistant-1',
          turnItemId: 'turn-1',
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'PR #84844 merged!' }]
          }
        }
      ])
      const baseline = h.observe({ historical: true })
      expect(baseline.summary.lastAssistantMessage).toBe('PR #84844 merged!')
      expect(h.delivered).toHaveLength(0)

      // Turn 2: self-started wake turn with only a system wake notice (no agent work).
      h.writeItems([
        {
          itemId: 'turn-2',
          body: {
            kind: 'turn',
            turnId: 'agent:wake-2',
            userItemId: 'turn-2',
            state: 'running',
            startedAt: AT + 100
          }
        }
      ])
      h.observe()
      h.writeItems([
        {
          itemId: 'notice-2',
          turnItemId: 'turn-2',
          body: {
            kind: 'message',
            role: 'system',
            blocks: [{ type: 'text', text: 'Scheduled wake notice' }]
          }
        },
        {
          itemId: 'turn-2',
          revision: 2,
          body: {
            kind: 'turn',
            turnId: 'agent:wake-2',
            userItemId: 'turn-2',
            state: 'completed',
            outcome: 'success',
            startedAt: AT + 100,
            completedAt: AT + 110
          }
        }
      ])
      const noWork = h.observe()
      expect(noWork.noWorkWakeTurn).toBe(true)
      expect(noWork.quiet).toBe(true)
      expect(noWork.summary.lastAssistantMessage).toBe('PR #84844 merged!')
      expect(h.delivered).toHaveLength(0)

      // Turn 3: self-started wake turn runs a tool call and ends with no assistant prose.
      h.writeItems([
        {
          itemId: 'turn-3',
          body: {
            kind: 'turn',
            turnId: 'agent:wake-3',
            userItemId: 'turn-3',
            state: 'running',
            startedAt: AT + 200
          }
        }
      ])
      h.observe()
      h.writeItems([
        {
          itemId: 'tool-3',
          turnItemId: 'turn-3',
          body: {
            kind: 'tool-call',
            callId: 'call-3',
            name: 'run_command',
            input: { CommandLine: 'node check-prs.mjs' },
            state: 'completed'
          }
        },
        {
          itemId: 'turn-3',
          revision: 2,
          body: {
            kind: 'turn',
            turnId: 'agent:wake-3',
            userItemId: 'turn-3',
            state: 'completed',
            outcome: 'success',
            startedAt: AT + 200,
            completedAt: AT + 210
          }
        }
      ])
      const toolOnly = h.observe()
      expect(toolOnly.noWorkWakeTurn).toBeUndefined()
      expect(toolOnly.quiet).toBeUndefined()
      expect(toolOnly.withoutAssistantMessage).toBe(true)
      // Sidebar preview keeps the previous real reply while the alert falls back to a generic line.
      expect(toolOnly.summary.lastAssistantMessage).toBe('PR #84844 merged!')
      expect(h.delivered).toHaveLength(1)
      expect(h.delivered[0]).toMatchObject({
        title: 'orca / main - Antigravity finished',
        body: 'Antigravity finished.'
      })

      // Turn 4: self-started wake turn writes new assistant prose and alerts with it.
      h.writeItems([
        {
          itemId: 'turn-4',
          body: {
            kind: 'turn',
            turnId: 'agent:wake-4',
            userItemId: 'turn-4',
            state: 'running',
            startedAt: AT + 300
          }
        }
      ])
      h.observe()
      h.writeItems([
        {
          itemId: 'assistant-4',
          turnItemId: 'turn-4',
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: 'PR #67922 got a review!' }]
          }
        },
        {
          itemId: 'turn-4',
          revision: 2,
          body: {
            kind: 'turn',
            turnId: 'agent:wake-4',
            userItemId: 'turn-4',
            state: 'completed',
            outcome: 'success',
            startedAt: AT + 300,
            completedAt: AT + 310
          }
        }
      ])
      const withProse = h.observe()
      expect(withProse.withoutAssistantMessage).toBeUndefined()
      expect(withProse.quiet).toBeUndefined()
      expect(h.delivered).toHaveLength(2)
      expect(h.delivered[1]).toMatchObject({
        title: 'orca / main - Antigravity finished',
        body: 'PR #67922 got a review!'
      })

      // Turn 5: failed self-started wake turn with no prose still alerts without replaying Turn 4.
      h.writeItems([
        {
          itemId: 'turn-5',
          body: {
            kind: 'turn',
            turnId: 'agent:wake-5',
            userItemId: 'turn-5',
            state: 'running',
            startedAt: AT + 400
          }
        }
      ])
      h.observe()
      h.writeItems([
        {
          itemId: 'turn-5',
          revision: 2,
          body: {
            kind: 'turn',
            turnId: 'agent:wake-5',
            userItemId: 'turn-5',
            state: 'completed',
            outcome: 'failure',
            startedAt: AT + 400,
            completedAt: AT + 410
          }
        }
      ])
      const failed = h.observe()
      expect(failed.noWorkWakeTurn).toBeUndefined()
      expect(failed.quiet).toBeUndefined()
      expect(failed.withoutAssistantMessage).toBe(true)
      expect(h.delivered).toHaveLength(3)
      expect(h.delivered[2]).toMatchObject({
        title: 'orca / main - Antigravity failed',
        body: 'Antigravity failed.'
      })
    } finally {
      h.dispose()
    }
  })
})
