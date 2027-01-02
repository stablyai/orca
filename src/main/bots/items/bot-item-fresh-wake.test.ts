import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import { BotSchema } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  formatFreshContextSystemWakePrompt,
  sendRoutineItemWakeInFreshContext,
  shouldRouteItemWakeToFreshContext,
  wasFreshItemWakeSent
} from './bot-item-fresh-wake'
import { BOT_ITEM_WAITING_CHECK_BACK_WHY } from './bot-item-waiting-check-back'
import { BotItemsStore } from './bot-items-store'

const T0 = 1_800_000_000_000
const BOT_A = 'bot-alpha'
const CHAT_A = '11111111-1111-4111-8111-111111111111'

let dir = ''
let items: BotItemsStore

function makeRuntime(): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests inject startConversation and submission hooks directly
  return {
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => undefined } }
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
      firstDb.close()
      firstDb = null

      secondDb = new OrchestrationDb(dbPath)
      const startedSessions: string[] = []
      const sent = await sendRoutineItemWakeInFreshContext({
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
        })
      })
      expect(sent).toBe(true)
      expect(startedSessions).toHaveLength(1)
      expect(startedSessions[0]).not.toBe(priorSessionId)
      expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
    } finally {
      firstDb?.close()
      secondDb?.close()
    }
  })

  it('recovers when Orca restarts in Window 2 (after startConversation/registration, before handover)', async () => {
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
        waitForHandover: async () => ({
          kind: 'found',
          submission: { dispatchState: 'pending', handoverRecorded: true }
        })
      })
      // Mail stays owed while prompt has not reached handover.
      expect(firstResult).toBe(false)
      expect(wasFreshItemWakeSent(firstDb, messageId)).toBe(false)
      expect(startedSessions).toHaveLength(1)

      // Same-process retry sees the session still queued and waits on it instead of launching a second chat.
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
        waitForHandover: async () => ({
          kind: 'found',
          submission: { dispatchState: 'pending', handoverRecorded: true }
        }),
        startConversation: async () => {
          throw new Error('must not start a duplicate chat in the same process')
        }
      })
      expect(sameProcessRetry).toBe(false)
      expect(startedSessions).toHaveLength(1)

      // Simulate restart before handover: earlier process's queued prompt will never be handed over.
      firstDb.close()
      firstDb = null
      secondDb = new OrchestrationDb(dbPath)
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
        })
      })
      expect(replayResult).toBe(true)
      expect(startedSessions).toHaveLength(2)
      expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
    } finally {
      firstDb?.close()
      secondDb?.close()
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
    'dedupes without starting a second chat when prior submission is $label',
    async ({ lookup }) => {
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
        firstDb.close()
        firstDb = null

        secondDb = new OrchestrationDb(dbPath)
        let starts = 0
        const replayed = await sendRoutineItemWakeInFreshContext({
          runtime: makeRuntime(),
          db: secondDb,
          bot,
          owed,
          mail,
          messageId,
          isFor: OWNER_ACTS_FOR,
          readSubmission: async () => lookup,
          startConversation: async () => {
            starts += 1
            return { sessionId: 'dup', clientMessageId: messageId, fingerprint: 'fp' }
          }
        })
        expect(replayed).toBe(true)
        expect(starts).toBe(0)
        expect(wasFreshItemWakeSent(secondDb, messageId)).toBe(true)
      } finally {
        firstDb?.close()
        secondDb?.close()
      }
    }
  )
})
