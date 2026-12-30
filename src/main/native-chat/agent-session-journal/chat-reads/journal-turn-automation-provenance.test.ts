import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { startStructuredAgentSessionContinuation } from '../../agent-session-wire/recovery/structured-agent-session-restart-continuation'
import { openJournalDomainDatabase } from '../database/journal-domain-database'
import { JournalSqlScope } from './journal-sql-scope'
import {
  collectTurnAutomationProvenance,
  withInheritedTurnAutomationProvenance
} from './journal-turn-automation-provenance'

describe('journal turn automation provenance across continuations', () => {
  it('preserves automation provenance across usage-limit and restart continuation turns without leaking to later normal turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'keep-open-cont-'))
    const { db } = openJournalDomainDatabase(join(dir, 'journal.db'))
    try {
      db.exec(
        `INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES('chat-1','workspace-1','e1')`
      )
      const insert = db.prepare(
        `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
          kind,message_role,turn_marker,lifecycle_state,turn_id,payload_json)
          VALUES('chat-1','e1',?,?,1,?,0,1,?,?,?,?,?,?)`
      )
      const recordItem = (
        itemId: string,
        sequence: number,
        kind: 'message' | 'turn',
        body: AgentJournalRenderItem['body'],
        turnId: string | null = null
      ) => {
        const item: AgentJournalRenderItem = {
          itemId,
          revision: 1,
          sequence,
          observedAt: sequence,
          body
        }
        insert.run(
          itemId,
          sequence,
          sequence,
          kind,
          kind === 'message' ? 'user' : null,
          kind === 'turn' ? 1 : 0,
          kind === 'turn' ? 'completed' : null,
          turnId,
          JSON.stringify(item)
        )
        return item
      }

      // Turn 1: connector automation turn with snapshotted keepWorkersOpen for a one-shot automation.
      recordItem('msg-1', 1, 'message', {
        kind: 'message',
        role: 'user',
        origin: 'connector',
        blocks: [{ type: 'text', text: 'Incoming alert' }],
        turnAutomationIds: ['auto-one-shot'],
        turnAutomationKeepWorkersOpenIds: ['auto-one-shot']
      })
      recordItem(
        'turn-1',
        2,
        'turn',
        { kind: 'turn', turnId: 'turn-1', state: 'interrupted', userItemId: 'msg-1' },
        'turn-1'
      )

      const scope = new JournalSqlScope(db, 'chat-1', 'e1')

      // Turn 2: usage-limit continuation inherits provenance at admission from Turn 1.
      const usageLimitBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue after usage limit.' }]
      }
      const admittedUsageLimit = withInheritedTurnAutomationProvenance(
        scope,
        usageLimitBody,
        'turn-1'
      )
      expect(admittedUsageLimit).toMatchObject({
        turnAutomationIds: ['auto-one-shot'],
        turnAutomationKeepWorkersOpenIds: ['auto-one-shot']
      })
      const msg2 = recordItem('msg-2', 3, 'message', admittedUsageLimit)
      recordItem(
        'turn-2',
        4,
        'turn',
        { kind: 'turn', turnId: 'turn-2', state: 'interrupted', userItemId: 'msg-2' },
        'turn-2'
      )
      expect(collectTurnAutomationProvenance(scope, [msg2], msg2)).toEqual({
        automationIds: ['auto-one-shot'],
        keepWorkersOpenIds: ['auto-one-shot']
      })

      // Turn 3: multi-hop restart continuation (resuming Turn 2, with no connectorClaim) preserves provenance.
      const sendSpy = vi.fn<Parameters<typeof startStructuredAgentSessionContinuation>[0]['send']>(
        async () => ({ ok: true, value: { submission: { dispatchState: 'accepted' } } })
      )
      await startStructuredAgentSessionContinuation(
        {
          currentFence: () => 1,
          send: sendSpy,
          awaitSettlement: async () => ({ dispatchState: 'accepted' }),
          awaitHandedOver: async () => ({ dispatchState: 'accepted' }),
          awaitDispatched: async () => ({ dispatchState: 'accepted' }),
          settleUnanswered: async () => ({ dispatchState: 'accepted' }),
          note: async () => undefined,
          liftRestartHold: async () => undefined,
          logger: { warn: () => {}, error: () => {} },
          answerAtAcceptance: true
        },
        'chat-1',
        { work: { id: 'turn-2' } },
        'cont-restart-1'
      )
      expect(sendSpy).toHaveBeenCalledWith(
        expect.objectContaining({ provenanceOfTurnItemId: 'turn-2' })
      )
      const restartInput = sendSpy.mock.calls[0]?.[0]
      expect(restartInput).toBeDefined()
      const admittedRestart = withInheritedTurnAutomationProvenance(
        scope,
        restartInput!.body,
        restartInput!.provenanceOfTurnItemId
      )
      expect(admittedRestart).toMatchObject({
        turnAutomationIds: ['auto-one-shot'],
        turnAutomationKeepWorkersOpenIds: ['auto-one-shot']
      })
      const msg3 = recordItem('msg-3', 5, 'message', admittedRestart)
      expect(collectTurnAutomationProvenance(scope, [msg3], msg3)).toEqual({
        automationIds: ['auto-one-shot'],
        keepWorkersOpenIds: ['auto-one-shot']
      })

      // Legacy/connector-claim-only continuation also resolves provenance by following cutTurnId.
      const claimOnlyMsg: AgentJournalRenderItem = {
        itemId: 'msg-claim-only',
        revision: 1,
        sequence: 6,
        observedAt: 6,
        body: {
          kind: 'message',
          role: 'user',
          origin: 'restart-continuation',
          blocks: [{ type: 'text', text: 'Continue after restart.' }],
          connectorClaim: { cutTurnId: 'turn-1', cutKind: 'restart', origin: [] }
        }
      }
      expect(collectTurnAutomationProvenance(scope, [claimOnlyMsg], claimOnlyMsg)).toEqual({
        automationIds: ['auto-one-shot'],
        keepWorkersOpenIds: ['auto-one-shot']
      })

      // Turn 4: subsequent ordinary user message in the same shared bot chat inherits nothing.
      const normalUserMsg: AgentJournalRenderItem = {
        itemId: 'msg-4',
        revision: 1,
        sequence: 7,
        observedAt: 7,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Unrelated user question' }]
        }
      }
      expect(collectTurnAutomationProvenance(scope, [normalUserMsg], normalUserMsg)).toEqual({
        automationIds: [],
        keepWorkersOpenIds: []
      })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
