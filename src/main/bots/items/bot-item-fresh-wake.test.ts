import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { BotSchema } from '#shared/bot-types'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  disposeFreshItemWakes,
  formatFreshContextSystemWakePrompt,
  sendRoutineItemWakeInFreshContext,
  shouldRouteItemWakeToFreshContext,
  wasFreshItemWakeSent
} from './bot-item-fresh-wake'
import { readDefaultFreshWakeSubmission } from './bot-item-fresh-wake-submission'
import { sendOwedBotItemMailOnce } from './bot-item-owed-mail'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import { BotItemsStore } from './bot-items-store'

const T0 = 1_800_000_000_000
const BOT_A = 'bot-alpha'
const CHAT_A = '11111111-1111-4111-8111-111111111111'

let dir = ''
let items: BotItemsStore

function makeRuntime(
  ensureStructuredAgentSessionHost: () => Promise<void> = async () => undefined
): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests inject startConversation and submission hooks directly
  return {
    parts: { chatHost: { ensureStructuredAgentSessionHost } }
  } as unknown as OrcaRuntimeService
}

function makeBot() {
  return BotSchema.parse({
    id: BOT_A,
    name: 'Alpha',
    hostId: 'local',
    folder: 'alpha',
    folderWorkspaceId: 'ws-alpha',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: CHAT_A,
    systemWakeContext: 'new',
    createdAt: T0,
    updatedAt: T0
  })
}

function makeOwed(id = 42) {
  const actor = { kind: 'bot' as const, botId: BOT_A, chatId: CHAT_A }
  const { uid } = items.add(
    {
      ownerBotId: BOT_A,
      chatId: CHAT_A,
      source: { kind: 'home', title: null },
      actsForAccounts: null,
      title: 'Wait check',
      status: 'working',
      links: []
    },
    actor,
    T0
  )
  items.set(uid, { status: 'waiting', note: 'Waiting on review' }, actor, T0)
  const item = items.get(uid)!
  return {
    item,
    owed: {
      id,
      ownerBotId: BOT_A,
      chatId: CHAT_A,
      askedByChatId: null,
      changes: [
        {
          item,
          event: {
            id,
            itemUid: item.uid,
            kind: 'commented' as const,
            actor: { kind: 'orca' as const, why: BOT_ITEM_WAITING_CHECK_BACK_WHY },
            data: { text: 'Waited 3 days.' },
            createdAt: T0
          },
          workIsFor: undefined
        }
      ]
    }
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-fresh-wake-'))
  items = BotItemsStore.open(':memory:')
})

afterEach(() => {
  vi.restoreAllMocks()
  items.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('fresh-context routine item check-back delivery and crash recovery', () => {
  it('routes routine check-backs to a fresh context only when opted in, keeping owner comments in the real chat', () => {
    const { item, owed } = makeOwed(1)
    const ownerChange = [
      {
        item,
        event: {
          id: 2,
          itemUid: item.uid,
          kind: 'commented' as const,
          actor: { kind: 'owner' as const },
          data: { text: 'Ship it now' },
          createdAt: T0
        },
        workIsFor: undefined
      }
    ]
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'home' }, owed.changes)).toBe(
      false
    )
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'new' }, owed.changes)).toBe(true)
    expect(shouldRouteItemWakeToFreshContext({ systemWakeContext: 'new' }, ownerChange)).toBe(false)
    expect(
      formatFreshContextSystemWakePrompt({ subject: 'Orca checked back', body: '- Item 1' })
    ).toContain('running in a fresh chat')
  })

  it('recovers when Orca restarts in Window 1 (session created, prompt withdrawn/rejected before handover)', async () => {
    const dbPath = join(dir, 'window1.sqlite')
    let firstDb: OrchestrationDb | null = new OrchestrationDb(dbPath)
    let secondDb: OrchestrationDb | null = null
    try {
      const bot = makeBot()
      const { owed } = makeOwed(41)
      const mail = { subject: 'Orca checked back', body: '- Item 1 has waited 3 days.' }
      const messageId = 'msg_item_41'

      // Simulate Window 1: receipt checkpointed with priorSessionId, prompt journaled & withdrawn on restart.
      const priorSessionId = 'prior-window1-session'
      firstDb.mutationReceipts.beginMutationReceipt({
        callerFingerprint: 'orca:bot-item-fresh-wake',
        requestId: messageId,
        method: 'bot.itemFreshWake',
        payloadHash: `${bot.id}:${owed.id}`
      })
      firstDb.mutationReceipts.checkpointPendingMutationReceipt({
        callerFingerprint: 'orca:bot-item-fresh-wake',
        requestId: messageId,
        method: 'bot.itemFreshWake',
        payloadHash: `${bot.id}:${owed.id}`,
        receipt: priorSessionId
      })
      disposeFreshItemWakes(firstDb)
      firstDb.close()
      firstDb = null

      secondDb = new OrchestrationDb(dbPath)
      const startedSessions: string[] = []
      const settledMark = Promise.withResolvers<readonly number[]>()
      const returned = await sendRoutineItemWakeInFreshContext({
        runtime: makeRuntime(),
        db: secondDb,
        bot,
        owed,
        mail,
        messageId,
        isFor: OWNER_ACTS_FOR,
        readSubmission: async (sid) =>
          sid === priorSessionId
            ? {
                kind: 'found',
                submission: {
                  dispatchState: 'rejected',
                  handoverRecorded: true,
                  answeredInTurn: null,
                  rejection: agentSessionFailureFact('hostRestarted', { neverReachedAgent: true })
                }
              }
            : { kind: 'missing' },
        startConversation: async (_target, input) => {
          startedSessions.push(input.sessionId ?? '')
          return { sessionId: input.sessionId ?? '', clientMessageId: messageId, fingerprint: 'fp' }
        },
        waitForHandover: async () => ({
          kind: 'found',
          submission: { dispatchState: 'accepted', handoverRecorded: true, handedOverAt: T0 + 10 }
        }),
        markMailSent: async (ids) => settledMark.resolve(ids)
      })
      // Drain returns immediately while the detached observer settles handover and marks mail sent.
      expect(returned).toBe(false)
      expect(await settledMark.promise).toEqual([41])
      expect(startedSessions).toHaveLength(1)
      expect(startedSessions[0]).not.toBe(priorSessionId)
      expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
    } finally {
      if (firstDb) {
        disposeFreshItemWakes(firstDb)
        firstDb.close()
      }
      if (secondDb) {
        disposeFreshItemWakes(secondDb)
        secondDb.close()
      }
    }
  })

  it('recovers when Orca restarts in Window 2 and never calls a duplicate starter while live pending', async () => {
    const dbPath = join(dir, 'window2.sqlite')
    let firstDb: OrchestrationDb | null = new OrchestrationDb(dbPath)
    let secondDb: OrchestrationDb | null = null
    try {
      const bot = makeBot()
      const { owed } = makeOwed(42)
      const mail = { subject: 'Orca checked back', body: '- Item 1 has waited 3 days.' }
      const messageId = 'msg_item_42'

      // First process starts chat, prompt stays queued without handover when process stops.
      const startedSessions: string[] = []
      const holdFirst = Promise.withResolvers<{
        kind: 'found'
        submission: { dispatchState: 'pending'; handoverRecorded: true }
      }>()
      const firstResult = await sendRoutineItemWakeInFreshContext({
        runtime: makeRuntime(),
        db: firstDb,
        bot,
        owed,
        mail,
        messageId,
        isFor: OWNER_ACTS_FOR,
        startConversation: async (_target, input) => {
          startedSessions.push(input.sessionId ?? '')
          return { sessionId: input.sessionId ?? '', clientMessageId: messageId, fingerprint: 'fp' }
        },
        waitForHandover: () => holdFirst.promise
      })
      // Mail stays owed while prompt has not reached handover.
      expect(firstResult).toBe(false)
      expect(wasFreshItemWakeSent(firstDb, messageId)).toBe(false)
      expect(startedSessions).toHaveLength(1)

      // Same-process retry sees the session still queued and NEVER calls the duplicate starter.
      const duplicateStarter = vi.fn(async () => {
        throw new Error('must not start a duplicate chat in the same process')
      })
      const sameProcessRetry = await sendRoutineItemWakeInFreshContext({
        runtime: makeRuntime(),
        db: firstDb,
        bot,
        owed,
        mail,
        messageId,
        isFor: OWNER_ACTS_FOR,
        readSubmission: async () => ({
          kind: 'found',
          submission: { dispatchState: 'pending', handoverRecorded: true }
        }),
        waitForHandover: () => holdFirst.promise,
        startConversation: duplicateStarter
      })
      expect(sameProcessRetry).toBe(false)
      expect(duplicateStarter).not.toHaveBeenCalled()
      expect(startedSessions).toHaveLength(1)

      // Simulate restart before handover: earlier process's queued prompt will never be handed over.
      disposeFreshItemWakes(firstDb)
      firstDb.close()
      firstDb = null
      secondDb = new OrchestrationDb(dbPath)
      const replayMark = Promise.withResolvers<readonly number[]>()
      const replayResult = await sendRoutineItemWakeInFreshContext({
        runtime: makeRuntime(),
        db: secondDb,
        bot,
        owed,
        mail,
        messageId,
        isFor: OWNER_ACTS_FOR,
        readSubmission: async (sid) =>
          sid === startedSessions[0]
            ? { kind: 'found', submission: { dispatchState: 'pending', handoverRecorded: true } }
            : { kind: 'missing' },
        startConversation: async (_target, input) => {
          startedSessions.push(input.sessionId ?? '')
          return { sessionId: input.sessionId ?? '', clientMessageId: messageId, fingerprint: 'fp' }
        },
        waitForHandover: async () => ({
          kind: 'found',
          submission: { dispatchState: 'accepted', handoverRecorded: true, handedOverAt: T0 + 20 }
        }),
        markMailSent: async (ids) => replayMark.resolve(ids)
      })
      expect(replayResult).toBe(false)
      expect(await replayMark.promise).toEqual([42])
      expect(startedSessions).toHaveLength(2)
      expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
    } finally {
      if (firstDb) {
        disposeFreshItemWakes(firstDb)
        firstDb.close()
      }
      if (secondDb) {
        disposeFreshItemWakes(secondDb)
        secondDb.close()
      }
    }
  })

  it.each([
    {
      label: 'handed over before restart',
      lookup: {
        kind: 'found' as const,
        submission: {
          dispatchState: 'pending' as const,
          handoverRecorded: true as const,
          handedOverAt: T0 + 5
        }
      }
    },
    {
      label: 'unknown dispatch outcome on restart',
      lookup: {
        kind: 'found' as const,
        submission: { dispatchState: 'unknown' as const, handoverRecorded: true as const }
      }
    },
    {
      label: 'unreadable journal on restart',
      lookup: { kind: 'unreadable' as const }
    }
  ])(
    'dedupes without starting a second chat or scheduling retry when prior submission is $label',
    async ({ lookup }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const dbPath = join(dir, 'dedup.sqlite')
      let firstDb: OrchestrationDb | null = new OrchestrationDb(dbPath)
      let secondDb: OrchestrationDb | null = null
      try {
        const bot = makeBot()
        const { owed } = makeOwed(50)
        const mail = { subject: 'Orca checked back', body: '- Item 1 has waited 3 days.' }
        const messageId = 'msg_item_50'

        firstDb.mutationReceipts.beginMutationReceipt({
          callerFingerprint: 'orca:bot-item-fresh-wake',
          requestId: messageId,
          method: 'bot.itemFreshWake',
          payloadHash: `${bot.id}:${owed.id}`
        })
        firstDb.mutationReceipts.checkpointPendingMutationReceipt({
          callerFingerprint: 'orca:bot-item-fresh-wake',
          requestId: messageId,
          method: 'bot.itemFreshWake',
          payloadHash: `${bot.id}:${owed.id}`,
          receipt: 'prior-handed-over-session'
        })
        disposeFreshItemWakes(firstDb)
        firstDb.close()
        firstDb = null

        secondDb = new OrchestrationDb(dbPath)
        const duplicateStarter = vi.fn(async () => ({
          sessionId: 'dup',
          clientMessageId: messageId,
          fingerprint: 'fp'
        }))
        const triggerDrain = vi.fn(async () => undefined)
        const replayed = await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db: secondDb,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          retryBaseMs: 500,
          readSubmission: async () => lookup,
          startConversation: duplicateStarter,
          triggerDrain
        })
        expect(replayed).toBe(true)
        expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
        // Advance past retry delays BEFORE disposal cancels any erroneously scheduled timer.
        await vi.advanceTimersByTimeAsync(65_000)
        expect(duplicateStarter).not.toHaveBeenCalled()
        expect(triggerDrain).not.toHaveBeenCalled()
      } finally {
        if (firstDb) {
          disposeFreshItemWakes(firstDb)
          firstDb.close()
        }
        if (secondDb) {
          disposeFreshItemWakes(secondDb)
          secondDb.close()
        }
        vi.useRealTimers()
      }
    }
  )

  it('does NOT block subsequent owner comments in the serial mail drain while routine handover is pending', async () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const bot = makeBot()
      const { owed: routineMail } = makeOwed(60)
      const { owed: ownerMail } = makeOwed(61)
      const pendingHandover = Promise.withResolvers<{
        kind: 'found'
        submission: { dispatchState: 'accepted'; handoverRecorded: true; handedOverAt: number }
      }>()
      const backgroundMarked = Promise.withResolvers<readonly number[]>()
      const delivered: number[] = []
      const markedSent: number[][] = []
      const startConversation = vi.fn(async (_t: typeof bot, input: { sessionId?: string }) => ({
        sessionId: input.sessionId ?? '',
        clientMessageId: 'msg_item_60',
        fingerprint: 'fp'
      }))
      let pageRead = 0
      const store = {
        owedMail: async () => {
          pageRead += 1
          return pageRead === 1
            ? { mails: [routineMail, ownerMail], through: 2 }
            : { mails: [], through: null }
        },
        markMailSent: async (ids: readonly number[]) => {
          markedSent.push([...ids])
        }
      }

      // Drain finishes immediately while routineMail's handover promise stays unresolved!
      await sendOwedBotItemMailOnce(
        store,
        async (mail) => {
          if (mail.id === routineMail.id) {
            return sendRoutineItemWakeInFreshContext({
              runtime: makeRuntime(),
              db,
              bot,
              owed: routineMail,
              mail: { subject: 'Orca checked back', body: '- Item 1' },
              messageId: 'msg_item_60',
              isFor: OWNER_ACTS_FOR,
              startConversation,
              waitForHandover: () => pendingHandover.promise,
              markMailSent: async (ids) => {
                markedSent.push([...ids])
                backgroundMarked.resolve(ids)
              }
            })
          }
          delivered.push(mail.id)
          return true
        },
        (error) => {
          throw error
        }
      )
      expect(delivered).toEqual([ownerMail.id])
      expect(markedSent).toEqual([[ownerMail.id]])
      expect(startConversation).toHaveBeenCalledTimes(1)
      expect(wasFreshItemWakeSent(db, 'msg_item_60')).toBe(false)

      // A repeated drain while handover is still pending must NOT launch a duplicate chat.
      const secondStarter = vi.fn(async () => {
        throw new Error('must not start a duplicate chat')
      })
      expect(
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db,
          bot,
          owed: routineMail,
          mail: { subject: 'Orca checked back', body: '- Item 1' },
          messageId: 'msg_item_60',
          isFor: OWNER_ACTS_FOR,
          readSubmission: async () => ({
            kind: 'found',
            submission: { dispatchState: 'pending', handoverRecorded: true }
          }),
          startConversation: secondStarter,
          waitForHandover: () => pendingHandover.promise
        })
      ).toBe(false)
      expect(secondStarter).not.toHaveBeenCalled()
      expect(startConversation).toHaveBeenCalledTimes(1)

      // Once handover completes in the background, receipt completes and owed mail is marked sent.
      pendingHandover.resolve({
        kind: 'found',
        submission: { dispatchState: 'accepted', handoverRecorded: true, handedOverAt: T0 + 100 }
      })
      expect(await backgroundMarked.promise).toEqual([routineMail.id])
      expect(wasFreshItemWakeSent(db, 'msg_item_60')).toBe(true)
    } finally {
      disposeFreshItemWakes(db)
      db.close()
    }
  })

  it('schedules automatic backoff retry after pre-handover rejection and after late post-timeout rejection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const db = new OrchestrationDb(':memory:')
    try {
      const bot = makeBot()
      const { owed } = makeOwed(70)
      const mail = { subject: 'Orca checked back', body: '- Item 1' }
      const messageId = 'msg_item_70'

      let attempt = 0
      let waitCalls = 0
      const markedSent: number[][] = []
      const runDrain = async (): Promise<void> => {
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          retryBaseMs: 500,
          observeDelayMs: 200,
          startConversation: async (_t, input) => {
            attempt += 1
            return {
              sessionId: input.sessionId ?? '',
              clientMessageId: messageId,
              fingerprint: 'fp'
            }
          },
          waitForHandover: async () => {
            waitCalls += 1
            // Attempt 1: stays queued past initial handover wait (call 1), then transitions to rejected (call 2)!
            if (attempt === 1) {
              return waitCalls === 1
                ? {
                    kind: 'found',
                    submission: { dispatchState: 'pending', handoverRecorded: true }
                  }
                : {
                    kind: 'found',
                    submission: {
                      dispatchState: 'rejected',
                      handoverRecorded: true,
                      answeredInTurn: null,
                      rejection: agentSessionFailureFact('providerStartFailed', {
                        neverReachedAgent: true
                      })
                    }
                  }
            }
            // Attempt 2 (triggered automatically by backoff retry): reaches handover!
            return {
              kind: 'found',
              submission: {
                dispatchState: 'accepted',
                handoverRecorded: true,
                handedOverAt: T0 + 50
              }
            }
          },
          markMailSent: async (ids) => {
            markedSent.push([...ids])
          },
          triggerDrain: runDrain
        })
      }

      // First attempt starts and stays queued past its initial handover wait.
      await runDrain()
      expect(attempt).toBe(1)
      expect(wasFreshItemWakeSent(db, messageId)).toBe(false)

      // Advance past observeDelayMs so the detached observer sees the late rejection and schedules retry.
      await vi.advanceTimersByTimeAsync(250)
      expect(waitCalls).toBe(2)
      expect(attempt).toBe(1)
      expect(wasFreshItemWakeSent(db, messageId)).toBe(false)

      // Advance past retryBaseMs (500ms) -> backoff retry automatically runs attempt 2 and delivers!
      await vi.advanceTimersByTimeAsync(550)
      expect(attempt).toBe(2)
      expect(markedSent).toEqual([[owed.id]])
      expect(wasFreshItemWakeSent(db, messageId)).toBe(true)
    } finally {
      disposeFreshItemWakes(db)
      db.close()
      vi.useRealTimers()
    }
  })

  it('keeps observing queued openings past the 20-cycle pass, retries on late rejection, and cancels continuation on dispose', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const db = new OrchestrationDb(':memory:')
    const disposeDb = new OrchestrationDb(':memory:')
    try {
      const bot = makeBot()
      const { owed } = makeOwed(80)
      const mail = { subject: 'Orca checked back', body: '- Item 1' }
      const messageId = 'msg_item_80'

      let attempt = 0
      let waitCalls = 0
      const markedSent: number[][] = []
      const runDrain = async (): Promise<void> => {
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          observeDelayMs: 10,
          retryBaseMs: 500,
          startConversation: async (_t, input) => {
            attempt += 1
            return {
              sessionId: input.sessionId ?? '',
              clientMessageId: messageId,
              fingerprint: 'fp'
            }
          },
          waitForHandover: async () => {
            waitCalls += 1
            if (attempt === 1) {
              // First 22 checks stay queued (past the 20-cycle pass limit); check 23 is rejected.
              if (waitCalls <= 22) {
                return {
                  kind: 'found',
                  submission: { dispatchState: 'pending', handoverRecorded: true }
                }
              }
              return {
                kind: 'found',
                submission: {
                  dispatchState: 'rejected',
                  handoverRecorded: true,
                  answeredInTurn: null,
                  rejection: agentSessionFailureFact('providerStartFailed', {
                    neverReachedAgent: true
                  })
                }
              }
            }
            return {
              kind: 'found',
              submission: {
                dispatchState: 'accepted',
                handoverRecorded: true,
                handedOverAt: T0 + 100
              }
            }
          },
          markMailSent: async (ids) => {
            markedSent.push([...ids])
          },
          triggerDrain: runDrain
        })
      }

      await runDrain()
      // Complete pass 1 (20 pending checks).
      await vi.advanceTimersByTimeAsync(250)
      expect(waitCalls).toBe(20)
      expect(attempt).toBe(1)
      expect(wasFreshItemWakeSent(db, messageId)).toBe(false)

      // While awaiting the continuation pass, a repeated drain must NOT launch a duplicate chat.
      const duplicateStarter = vi.fn(async () => {
        throw new Error('must not start duplicate chat during continuation')
      })
      expect(
        await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          readSubmission: async () => ({
            kind: 'found',
            submission: { dispatchState: 'pending', handoverRecorded: true }
          }),
          startConversation: duplicateStarter
        })
      ).toBe(false)
      expect(duplicateStarter).not.toHaveBeenCalled()

      // Advance into continuation pass 2: cycle 23 detects late rejection and schedules retry.
      await vi.advanceTimersByTimeAsync(30_200)
      expect(waitCalls).toBe(23)
      expect(attempt).toBe(1)
      expect(wasFreshItemWakeSent(db, messageId)).toBe(false)

      // Backoff retry runs attempt 2 and delivers cleanly.
      await vi.advanceTimersByTimeAsync(550)
      expect(attempt).toBe(2)
      expect(markedSent).toEqual([[owed.id]])
      expect(wasFreshItemWakeSent(db, messageId)).toBe(true)

      // Disposal cancels any scheduled continuation timer with zero post-dispose checks.
      const { owed: owedDispose } = makeOwed(81)
      let disposeWaitCalls = 0
      await sendRoutineItemWakeInFreshContext({
        runtime: makeRuntime(),
        db: disposeDb,
        bot,
        owed: owedDispose,
        mail,
        messageId: 'msg_item_81',
        isFor: OWNER_ACTS_FOR,
        observeDelayMs: 10,
        startConversation: async (_t, input) => ({
          sessionId: input.sessionId ?? '',
          clientMessageId: 'msg_item_81',
          fingerprint: 'fp'
        }),
        waitForHandover: async () => {
          disposeWaitCalls += 1
          return {
            kind: 'found',
            submission: { dispatchState: 'pending', handoverRecorded: true }
          }
        }
      })
      await vi.advanceTimersByTimeAsync(250)
      expect(disposeWaitCalls).toBe(20)
      disposeFreshItemWakes(disposeDb)
      await vi.advanceTimersByTimeAsync(65_000)
      expect(disposeWaitCalls).toBe(20)
    } finally {
      disposeFreshItemWakes(db)
      disposeFreshItemWakes(disposeDb)
      db.close()
      disposeDb.close()
      vi.useRealTimers()
    }
  })

  it.each(['missing-record', 'ensure-throws', 'host-null'] as const)(
    'does not mark check-back sent via default submission reader on failed start (%s) and retries cleanly',
    async (mode) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const db = new OrchestrationDb(':memory:')
      try {
        setStructuredAgentSessionHost(null)
        let hostReady = mode === 'missing-record'
        const bot = makeBot()
        const { owed } = makeOwed(90)
        const mail = { subject: 'Orca checked back', body: '- Item 1' }
        const messageId = `msg_item_90_${mode}`
        let attempt = 0
        const markedSent: number[][] = []
        const absentHost = {
          deps: {
            store: {
              getConversation: () => null,
              isSessionUnreadable: () => false
            }
          },
          readJournal: async () => {
            throw new Error('conversation does not exist')
          }
        }
        const runtime = makeRuntime(async () => {
          if (!hostReady && mode === 'ensure-throws') {
            throw new Error('chat host offline')
          }
        })
        const runDrain = async (): Promise<boolean> =>
          sendRoutineItemWakeInFreshContext({
            runtime,
            db,
            bot,
            owed,
            mail,
            messageId,
            isFor: OWNER_ACTS_FOR,
            retryBaseMs: 500,
            readSubmission: (sid, mid) =>
              readDefaultFreshWakeSubmission(
                runtime,
                sid,
                mid,
                hostReady
                  ? {
                      getHost: () => absentHost,
                      getRecordStore: () => ({ getRecord: () => null })
                    }
                  : undefined
              ),
            startConversation: async (_t, input) => {
              attempt += 1
              if (attempt === 1) {
                throw new Error('startConversation failed before creating chat')
              }
              return {
                sessionId: input.sessionId ?? '',
                clientMessageId: messageId,
                fingerprint: 'fp'
              }
            },
            waitForHandover: async () => ({
              kind: 'found',
              submission: {
                dispatchState: 'accepted',
                handoverRecorded: true,
                handedOverAt: T0 + 10
              }
            }),
            markMailSent: async (ids) => {
              markedSent.push([...ids])
            },
            triggerDrain: async () => {
              await runDrain()
            }
          })

        expect(await runDrain()).toBe(false)
        expect(wasFreshItemWakeSent(db, messageId)).toBe(false)
        const expectedReceipt = mode === 'missing-record' ? undefined : 'pending'
        expect(
          db.mutationReceipts.getMutationReceipt('orca:bot-item-fresh-wake', messageId)?.state
        ).toBe(expectedReceipt)

        // Once host is available with no persisted conversation, scheduled retry reclaims and delivers.
        hostReady = true
        await vi.advanceTimersByTimeAsync(550)
        expect(attempt).toBe(2)
        expect(markedSent).toEqual([[owed.id]])
        expect(wasFreshItemWakeSent(db, messageId)).toBe(true)
      } finally {
        disposeFreshItemWakes(db)
        db.close()
        setStructuredAgentSessionHost(null)
        vi.useRealTimers()
      }
    }
  )
})
