import { expect, it } from 'vitest'
import { AGENT_SESSION_STALLED_TURN_SEND_REASON } from '../../../../../../shared/agent-session/delivery/agent-session-stalled-turn-send'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { stripNoiseMessages } from '../../../../../../shared/native-chat/transcript/messages/native-chat-noise'
import {
  structuredAgentSessionDeliveryNotices,
  structuredAgentSessionStalledTurnNotices
} from '../../session/structured/delivery/structured-agent-session-delivery-notices'
import {
  sameNoticesKept,
  stabilizeDeliveryNotices
} from '../../session/structured/delivery/use-structured-agent-session-delivery-notices'
import type { StructuredAgentSessionPendingSend } from '../../session/structured/delivery/structured-agent-session-pending-sends'
import { structuredAgentSessionSendBody } from '../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { transcriptTailRow } from './native-chat-transcript-tail-row'

it('hides opening activity only for a shown pending send before a turn runs', () => {
  const message: NativeChatMessage = {
    id: 'opening',
    role: 'user',
    source: 'transcript',
    timestamp: null,
    blocks: [{ type: 'text', text: 'Explain this tag.' }]
  }
  const opening = {
    liveTurnKey: undefined,
    runningTurnId: null,
    shownRows: [message],
    deliveryNotices: new Map([[message.id, { sending: true as const }]]),
    stopping: false
  }

  expect(transcriptTailRow(true, null, opening)).toBeNull()
  expect(transcriptTailRow(true, null, { ...opening, runningTurnId: 'running' })).toBe('activity')
  expect(transcriptTailRow(true, null, { ...opening, deliveryNotices: undefined })).toBe('activity')

  const shownRows = stripNoiseMessages([
    { ...message, blocks: [{ type: 'text', text: '<system-reminder> Explain this tag.' }] }
  ])
  expect(transcriptTailRow(true, null, { ...opening, shownRows })).toBe('activity')
})

it('skips scanning shownRows through notice stabilization when only historical stalled-turn notices exist', () => {
  const stalledSubmission: AgentJournalSubmission = {
    clientMessageId: 'stalled-1',
    fence: 1,
    payloadFingerprint: 'fp-stalled-1',
    dispatchState: 'unknown',
    providerItemId: null,
    reason: AGENT_SESSION_STALLED_TURN_SEND_REASON,
    submittedAt: 1,
    resolvedAt: 1
  }
  const emptyNotices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [],
    agentName: 'Codex',
    startFailures: []
  })
  const rawHistorical = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [stalledSubmission],
    agentName: 'Codex',
    startFailures: []
  })
  const stabilizedHistorical = sameNoticesKept(emptyNotices, rawHistorical)
  expect(stabilizedHistorical.size).toBe(1)
  expect(stabilizedHistorical.hasSending).toBe(false)

  // Transition to a pending send must flip hasSending back to true and hide opening activity.
  const pendingSubmission: AgentJournalSubmission = {
    clientMessageId: 'pending-1',
    fence: 1,
    payloadFingerprint: 'fp-pending-1',
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    submittedAt: 2,
    resolvedAt: null
  }
  const stabilizedPending = sameNoticesKept(
    stabilizedHistorical,
    structuredAgentSessionDeliveryNotices({
      pending: [],
      submissions: [stalledSubmission, pendingSubmission],
      agentName: 'Codex',
      startFailures: []
    })
  )
  expect(stabilizedPending.hasSending).toBe(true)
  expect(
    transcriptTailRow(true, null, {
      liveTurnKey: undefined,
      runningTurnId: null,
      shownRows: [{ id: agentJournalSubmissionKey('pending-1') }],
      deliveryNotices: stabilizedPending,
      stopping: false
    })
  ).toBeNull()

  // Settling back to historical notices only must restore hasSending: false with zero row scans.
  const settledHistorical = sameNoticesKept(stabilizedPending, rawHistorical)
  expect(settledHistorical.hasSending).toBe(false)
  for (const n of [1_000, 10_000]) {
    let lookups = 0
    const trackedNotices = Object.assign(new Map(settledHistorical), {
      hasSending: settledHistorical.hasSending,
      get(key: string) {
        lookups += 1
        return settledHistorical.get(key)
      }
    })
    const shownRows = Array.from({ length: n }, (_, i) => ({ id: `row-${i}` }))
    expect(
      transcriptTailRow(true, null, {
        liveTurnKey: undefined,
        runningTurnId: null,
        shownRows,
        deliveryNotices: trackedNotices,
        stopping: false
      })
    ).toBe('activity')
    expect(lookups).toBe(0)
  }
})

it('does zero entry visits on repeated unchanged renders after a historical notice update', () => {
  const emptyNotices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [],
    agentName: 'Codex',
    startFailures: []
  })
  const submissions: AgentJournalSubmission[] = Array.from({ length: 1_000 }, (_, i) => ({
    clientMessageId: `stalled-${i}`,
    fence: 1,
    payloadFingerprint: `fp-${i}`,
    dispatchState: 'unknown',
    providerItemId: null,
    reason: AGENT_SESSION_STALLED_TURN_SEND_REASON,
    submittedAt: i + 1,
    resolvedAt: i + 1
  }))
  const rawHistorical = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions,
    agentName: 'Codex',
    startFailures: []
  })

  // First update stabilizes the 1,000 historical notices and stores { raw, stable }.
  let visits = 0
  const countedRaw = Object.assign(new Map(rawHistorical), {
    hasSending: rawHistorical.hasSending,
    [Symbol.iterator]() {
      visits += 1
      return rawHistorical[Symbol.iterator]()
    }
  })
  const firstStable = stabilizeDeliveryNotices(
    { raw: emptyNotices, stable: emptyNotices },
    countedRaw
  )
  expect(firstStable.size).toBe(1_000)
  expect(firstStable.hasSending).toBe(false)
  expect(visits).toBe(1)

  // Repeated unchanged renders with the same raw map reference must do 0 entry visits.
  const committed = { raw: countedRaw, stable: firstStable }
  visits = 0
  for (let render = 0; render < 100; render += 1) {
    expect(stabilizeDeliveryNotices(committed, countedRaw)).toBe(firstStable)
  }
  expect(visits).toBe(0)
})

it('reuses historical stalled-turn notices when only pending sends change', () => {
  for (const count of [100, 1_000]) {
    const submissions: AgentJournalSubmission[] = Array.from({ length: count }, (_, i) => ({
      clientMessageId: `stalled-${i}`,
      fence: 1,
      payloadFingerprint: `fp-${i}`,
      dispatchState: 'unknown',
      providerItemId: null,
      reason: AGENT_SESSION_STALLED_TURN_SEND_REASON,
      submittedAt: i,
      resolvedAt: i
    }))
    const stalledTurnNotices = structuredAgentSessionStalledTurnNotices(submissions, 'Codex')
    for (const pendingCount of [0, 1, 2]) {
      const notices = structuredAgentSessionDeliveryNotices({
        pending: Array.from(
          { length: pendingCount },
          (_, i): StructuredAgentSessionPendingSend => ({
            clientMessageId: `new-${i}`,
            sessionId: 'sess-1',
            body: structuredAgentSessionSendBody(`follow-up ${i}`, []),
            previewUris: [],
            queuedAt: i,
            phase: 'sending',
            issued: true
          })
        ),
        submissions,
        agentName: 'Codex',
        startFailures: [],
        stalledTurnNotices
      })
      expect(notices.size).toBe(count + pendingCount)
      expect(notices.hasSending).toBe(pendingCount > 0)
      for (const [id, notice] of stalledTurnNotices) {
        expect(notices.get(id)).toBe(notice)
      }
    }
  }
})
