// Whom an ended turn acts for, read from its journal as the Slack mirror and an adopted turn read it:
// a paired device Orca can't place as the owner typing a steer the provider took into the turn makes
// it no longer the owner's; a send only scoped to the turn, which the provider never took, does not.
import { describe, expect, it } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { usageLimitContinueMutation } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message'
import { createReportContinuationRig } from './external-conversation-report-continuation-rig.test-fixture'
import {
  LINK,
  NOW as REPORT_NOW,
  RESETS_AT,
  SESSION_ID,
  THREAD,
  WORKTREE_ID
} from './external-conversation-report-continuation.test-fixture'
import { endedTurn, endedTurnAttribution } from './external-conversation-ended-turn'
import { resolveOriginTurnEnd } from './external-conversation-origin-turn-end'
import { chatTurnFor } from './external-conversation-turn-state'
import type { ConversationChat } from './external-conversation-chat'
import type { LinkedConversation } from './external-conversation-links'

const TURN = 'turn-1'
const CURSOR = { epoch: 'e1', sequence: 10 }
const host = { by: 'host' }
const unclaimed = { by: 'device', deviceId: 'd4' }

let seq = 0
const row = (itemId: string, body: unknown, extra: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields the readers read.
  ({
    itemId,
    revision: 1,
    sequence: ++seq,
    observedAt: seq,
    body,
    ...extra
  }) as AgentJournalRenderItem
const message = (typedBy: unknown) => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'go' }],
  typedBy
})
const send = (clientMessageId: string, answeredInTurn?: unknown) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a submission with only the fields the readers read.
  ({
    clientMessageId,
    origin: 'client',
    source: { kind: 'user' },
    dispatchState: 'accepted',
    ...(answeredInTurn ? { answeredInTurn } : {})
  }) as unknown as AgentJournalSubmission

/** The owner's host-typed turn, with a paired device's send steered in: taken by the provider, or
 *  only scoped to the turn. */
function journal(steer: 'taken' | 'scoped') {
  seq = 0
  const steered = agentJournalSubmissionKey('c2')
  const items = [
    row('u1', message(host)),
    row('t1', { kind: 'turn', turnId: TURN, state: 'completed', userItemId: 'u1' }),
    row(steered, message(unclaimed), { turnScope: { kind: 'turn', turnItemId: 't1' } })
  ]
  const submissions = [
    send('c2', steer === 'taken' ? { turnItemId: 't1', via: 'steer' } : undefined)
  ]
  return { items, submissions }
}

function chatOf(steer: 'taken' | 'scoped') {
  const { items, submissions } = journal(steer)
  const opener = items[0]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readers call only these journal reads.
  return {
    journalReads: async () => ({
      operationWindow: async () => ({ snapshot: { items, submissions, cursor: CURSOR } }),
      canonicalItemIds: async () => [],
      turnAttribution: async () => ({
        cursor: CURSOR,
        turnItemId: 't1',
        opener,
        stamps: [],
        messages: steer === 'taken' ? [opener, items[2]!] : [opener]
      })
    })
  } as unknown as ConversationChat
}

const ownerThread = chatTurnFor('local', 'owner')

describe('an ended turn of the owner’s thread', () => {
  it('is never the owner’s once a device Orca can’t place as the owner steered into it', async () => {
    const full = await endedTurn(chatOf('taken'), 'chat', TURN, CURSOR)
    expect(full.typedByAnother).toBe(true)
    expect(ownerThread(full).turnFor).toBe('someone_else')
    const indexed = await endedTurnAttribution(chatOf('taken'), 'chat', TURN, CURSOR)
    expect(indexed.typedByAnother).toBe(true)
    expect(ownerThread(indexed).turnFor).toBe('someone_else')
  })
})

describe('a background follow-up whose connector origin accepted a steer', () => {
  const thread = {
    source: 'slack' as const,
    externalId: 'T00000000:C00000000:1700000000.000100:U00000000'
  }
  const linked: LinkedConversation = {
    workspace: { worktreeId: 'ws-1', sshHostId: null },
    link: {
      ...thread,
      sessionId: 'session-1',
      agent: 'claude',
      paneKey: 'chat:session-1',
      bot: { kind: 'bot', botId: 'agent-1' },
      createdAt: 1
    }
  }

  function followupChat(options: { originSteered: boolean; distantOrigin: boolean }) {
    seq = 0
    const originOpener = row('u-origin', {
      kind: 'message',
      role: 'user',
      origin: 'connector',
      connectorConversation: thread,
      connectorDelivery: { account: 'acct-1', conversation: thread, deliveryId: 'del-origin' },
      blocks: [{ type: 'text', text: 'check this' }]
    })
    const originTurn = row('t-origin', {
      kind: 'turn',
      turnId: 'origin-turn',
      state: 'completed',
      userItemId: 'u-origin'
    })
    const steerKey = agentJournalSubmissionKey('c-steer')
    const steerItem = row(steerKey, message(host), {
      turnScope: { kind: 'turn', turnItemId: 't-origin' }
    })
    const followupTurn = row('t-followup', {
      kind: 'turn',
      turnId: 'followup-turn',
      state: 'completed',
      originTurnItemId: 't-origin'
    })
    const items = options.distantOrigin
      ? [followupTurn]
      : [originOpener, originTurn, ...(options.originSteered ? [steerItem] : []), followupTurn]
    const submissions = options.originSteered
      ? [send('c-steer', { turnItemId: 't-origin', via: 'steer' })]
      : []
    const cursor = { epoch: 'e1', sequence: seq }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn calls only these journalReads methods.
    const chat = {
      journalReads: async () => ({
        operationWindow: async () => ({ snapshot: { items, submissions, cursor } }),
        canonicalItemIds: async () => [],
        turnAttributions: async () => [
          {
            cursor,
            turnItemId: 't-origin',
            opener: originOpener,
            stamps: [],
            messages: options.originSteered ? [originOpener, steerItem] : [originOpener]
          }
        ]
      })
    } as unknown as ConversationChat
    return { chat, cursor }
  }

  it('omits answerDeliveryId when the origin turn took a steer (in-window and distant), while keeping it for a clean origin', async () => {
    for (const distantOrigin of [false, true]) {
      const steered = followupChat({ originSteered: true, distantOrigin })
      const steeredTurn = await endedTurn(
        steered.chat,
        'session-1',
        'followup-turn',
        steered.cursor
      )
      expect(steeredTurn.originAttributionSuppressed).toBe(true)
      const steeredEnd = resolveOriginTurnEnd({
        turn: steeredTurn,
        linked,
        origin: 'local',
        paneKey: 'chat:session-1',
        ended: { turnId: null, at: 100 }
      })
      expect(steeredEnd.endFields.origin).toBe('delivery')
      expect(steeredEnd.endFields).not.toHaveProperty('answerDeliveryId')

      const clean = followupChat({ originSteered: false, distantOrigin })
      const cleanTurn = await endedTurn(clean.chat, 'session-1', 'followup-turn', clean.cursor)
      expect(cleanTurn.originAttributionSuppressed).toBeUndefined()
      const cleanEnd = resolveOriginTurnEnd({
        turn: cleanTurn,
        linked,
        origin: 'local',
        paneKey: 'chat:session-1',
        ended: { turnId: null, at: 100 }
      })
      expect(cleanEnd.endFields.answerDeliveryId).toBe('del-origin')
    }
  })
})

describe('Slack-adopted automation event after Continue', () => {
  async function runSlackEventContinue(
    origin: 'client' | 'host',
    status: 'dispatched' | 'completed' | 'dispatch_failed'
  ) {
    const r = createReportContinuationRig()
    const event = {
      source: 'slack' as const,
      event: 'message',
      occurredAt: REPORT_NOW,
      conversation: THREAD
    }
    const runRow = {
      id: 'run',
      status: 'dispatched',
      chatSessionId: SESSION_ID,
      resultsTo: 'thread',
      trigger: 'event',
      event
    }
    const body: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      origin: 'automation-run',
      blocks: [{ type: 'text', text: 'hello' }],
      automationRun: {
        runId: 'run',
        trigger: 'event',
        instructionsLength: 5,
        automation: {
          id: 'auto',
          name: 'Watch',
          enabled: true,
          updatedAt: REPORT_NOW,
          nextRunAt: REPORT_NOW,
          dtstart: REPORT_NOW,
          rrule: '',
          workspaceId: WORKTREE_ID,
          bot: { botId: 'agent-example' }
        },
        event
      }
    }
    Object.assign(r.store, { getAutomationRunsSnapshot: () => [runRow] })
    r.seam().adoptRun(
      THREAD,
      { worktreeId: WORKTREE_ID, sessionId: SESSION_ID, agent: 'antigravity', bot: LINK.bot },
      'Watch'
    )
    const opener = r.admitMessage('owner', body)
    r.startTurn(opener, REPORT_NOW)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pause notice is read.
    setStructuredAgentSessionHost({
      usageLimitContinue: { noticeAt: async () => RESETS_AT }
    } as never)
    try {
      await r.endTurn({
        turnItemId: 't1',
        opener,
        outcome: 'failure',
        at: REPORT_NOW + 1000,
        usageLimit: true
      })
      const c = await usageLimitContinueMutation({
        sessionId: SESSION_ID,
        cut: { turnItemId: 't1', resetsAt: RESETS_AT },
        at: REPORT_NOW + 1100,
        expectedRuntimeFence: 1
      })
      const next = r.admitMessage(c.envelope.clientOperationId, c.body, {
        origin,
        continuesTurnItemId: c.usageLimitContinuationOfTurnItemId
      })
      r.startTurn(next, REPORT_NOW + 1200)
      runRow.status = status
      await r.endTurn({
        turnItemId: 't2',
        opener: next,
        outcome: 'success',
        at: REPORT_NOW + 1500,
        assistantText: 'answer'
      })
      return r.postedThreadReplies()
    } finally {
      setStructuredAgentSessionHost(null)
      r.cleanup()
    }
  }

  it.each(['dispatched', 'completed', 'dispatch_failed'] as const)(
    'posts on manual Continue when the run is %s and refuses only an already-failed run',
    async (status) => {
      const posted = await runSlackEventContinue('client', status)
      if (status === 'dispatch_failed') {
        expect(posted.turnEndedMessages).toEqual([])
      } else {
        expect(posted.turnEndedEvents).toMatchObject([
          { stopReason: 'failure', resumes: true },
          { stopReason: 'success', lastAssistantMessage: 'answer' }
        ])
        expect(posted.turnEndedMessages).toEqual(['answer'])
      }
    }
  )

  it('posts on automatic host Continue even when the run is already dispatch_failed', async () => {
    const posted = await runSlackEventContinue('host', 'dispatch_failed')
    expect(posted.turnEndedMessages).toEqual(['answer'])
  })
})
