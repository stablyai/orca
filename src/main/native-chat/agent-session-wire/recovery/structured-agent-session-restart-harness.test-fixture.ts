import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  StructuredAgentSessionSendSettlement,
  type SendSettlementJournal
} from '../delivery/structured-agent-session-send-settlement'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { createStructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-host'
import { structuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'
import {
  BASE_TIME,
  openRestarts,
  openSettlements,
  seedRestartSessions
} from './structured-agent-session-restart-seed.test-fixture'

export async function createRestartHarness(
  input: Parameters<typeof seedRestartSessions>[0],
  followsSelection = true
) {
  const { store, journalDatabase, capsule, sessionsMap, byId, behaviors, delays, now } =
    await seedRestartSessions(input)
  const otherAccount = new Set<string>()
  const attempts: string[] = []
  const answeredSettlementWaits = new Map<string, number>()
  const handedOverSessions = new Set<string>()
  const publishedPhases = new Map<string, string[]>()
  const endedSessions = new Set<string>()
  const settlementJournal = (sessionId: string): SendSettlementJournal => {
    const item = byId.get(sessionId)
    if (!item) {
      return {
        submission: async (clientMessageId) => ({
          clientMessageId,
          fence: 1,
          payloadFingerprint: 'filler',
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          submittedAt: BASE_TIME,
          resolvedAt: null
        }),
        cursor: async () => ({ epoch: 'filler', sequence: 0 }),
        activeTurnId: () => null
      }
    }
    return {
      submission: (id) => item.journal.reads.submission(id),
      attemptEnded: () => endedSessions.has(sessionId),
      cursor: () => item.journal.reads.cursor(),
      activeTurnId: () => null
    }
  }
  const settlement = new StructuredAgentSessionSendSettlement(settlementJournal)
  openSettlements.push(settlement)

  let activeSettlementWaits = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: candidate eligibility checks only provider support via supportsRecord/supports.
  const adapter = {
    supports: () => true,
    supportsRecord: () => true
  } as unknown as StructuredAgentSessionAdapter

  const wiredSurfaces = structuredAgentSessionRestartResumeSurfaces(
    {
      revealSession: async () => ({ readable: true }),
      send: async (_caller, params) => {
        await params.beforeRun?.()
        const {
          sessionId,
          clientOperationId: clientMessageId,
          payloadFingerprint
        } = params.envelope
        const item = byId.get(sessionId)!
        item.clientMessageId = clientMessageId
        await item.journal.appendSubmission({
          clientMessageId,
          payloadFingerprint,
          body: params.body,
          fence: item.fence,
          handoverRecorded: true,
          origin: 'host'
        })
        const behavior = behaviors.get(sessionId)!
        attempts.push(sessionId)
        if (behavior === 'offline') {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'rejected',
            recovered: true,
            ...agentSessionFailureWords(agentSessionFailureFact('startFailed'), {
              surface: 'rejection'
            }),
            fence: item.fence
          })
        } else if (behavior === 'slow-handover') {
          setTimeout(() => {
            void item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'pending',
                turnScope: AGENT_JOURNAL_THREAD_SCOPE,
                fence: item.fence
              })
              .then(() => {
                handedOverSessions.add(sessionId)
                return item.journal.resolveDispatch({
                  clientMessageId,
                  state: 'accepted',
                  providerIdentity: {
                    provider: 'claude',
                    sessionId: `prov-${sessionId}`,
                    uuid: `msg-${sessionId}`
                  },
                  fence: item.fence
                })
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          }, 350)
        } else {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'pending',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            fence: item.fence
          })
          handedOverSessions.add(sessionId)
          settlement.publish(sessionId, settlementJournal(sessionId))
        }
        const delayMs = delays.get(sessionId) ?? 10
        const schedule = (fn: () => Promise<void>) =>
          delayMs === 0 ? fn() : void setTimeout(() => void fn(), delayMs)
        if (behavior === 'unknown') {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'unknown',
            reason: 'no answer',
            fence: item.fence
          })
          settlement.publish(sessionId, settlementJournal(sessionId))
        } else if (behavior === 'accept') {
          await schedule(() =>
            item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'accepted',
                providerIdentity: {
                  provider: 'claude',
                  sessionId: `prov-${sessionId}`,
                  uuid: `msg-${sessionId}`
                },
                fence: item.fence
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          )
        } else if (behavior === 'reject') {
          await schedule(() =>
            item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'rejected',
                ...agentSessionFailureWords(agentSessionFailureFact('writeFailed'), {
                  surface: 'rejection'
                }),
                fence: item.fence
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          )
        } else if (behavior === 'attempt-ended-unanswered') {
          setTimeout(() => {
            endedSessions.add(sessionId)
            settlement.publish(sessionId, settlementJournal(sessionId))
          }, 5)
        }
        const submission = await item.journal.reads.submission(clientMessageId)
        return {
          ok: true,
          replayed: false,
          fence: item.fence,
          cursor: item.journal.cursor(),
          value: { clientMessageId, submission: submission! }
        }
      },
      waitForSendSettlement: (sessionId, clientMessageId, options) => {
        activeSettlementWaits += 1
        if ((options.until ?? 'answered') === 'answered') {
          answeredSettlementWaits.set(sessionId, (answeredSettlementWaits.get(sessionId) ?? 0) + 1)
        }
        return settlement
          .wait(
            sessionId,
            clientMessageId,
            input.fastDispatchedTimeout && options.until === 'dispatched'
              ? { ...options, budgetMs: 15 }
              : options
          )
          .finally(() => {
            activeSettlementWaits -= 1
          })
      }
    },
    now
  )

  const restartResume = createStructuredAgentSessionRestartResume(
    {
      store,
      adapter,
      recoveryCapsule: capsule,
      launchAccountHome: async (record) =>
        otherAccount.has(record.sessionId)
          ? { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/other' }
          : followsSelection
            ? record.accountHome
            : null,
      logger: createStructuredAgentSessionLogger(),
      agents: claudeAndCodexDeclared(),
      journalDatabase
    },
    sessionsMap,
    {
      ...wiredSurfaces,
      readChildWork: () => undefined,
      childWorkOpen: () => false,
      publishStatus: (sessionId) => {
        const phase = sessionsMap.get(sessionId)?.restartResume?.phase
        input.onPublishStatus?.(sessionId, phase)
        if (phase) {
          const list = publishedPhases.get(sessionId) ?? []
          list.push(phase)
          publishedPhases.set(sessionId, list)
        }
      },
      answerWaitMs: input.answerWaitMs
    }
  )
  openRestarts.push(restartResume)

  return {
    restartResume,
    attempts,
    store,
    otherAccount,
    behaviors,
    byId,
    capsule,
    settlement,
    settlementJournal,
    publishedPhases,
    handedOverSessions,
    answeredSettlementWaits,
    activeSettlementWaits: () => activeSettlementWaits
  }
}
