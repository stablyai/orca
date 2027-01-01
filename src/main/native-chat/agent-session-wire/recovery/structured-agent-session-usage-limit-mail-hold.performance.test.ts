import type { ReleasedLimit } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { start } from './structured-agent-session-host-background'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

const NOW = 1_800_000_000_000
const RESET = NOW + 60_000

type MockSession = {
  child: null
  journal: {
    queuedMessages: {
      mailRelease?: { limit: ReleasedLimit; current: () => boolean }
      readonly releasedMailTurn: ReleasedLimit | undefined
      waitingCount: () => number
      pauses: () => Promise<{ reason: string }[]>
    }
  }
}

function createMailHoldSweepHarness(
  options: { mailCount: number; emptyCount?: number },
  io?: ReturnType<typeof countIo>
) {
  const emptyIds = Array.from({ length: options.emptyCount ?? 0 }, (_, i) => `empty-${i}`)
  const mailIds = Array.from({ length: options.mailCount }, (_, i) => `mail-${i}`)
  const sessionIds = [...emptyIds, ...mailIds]
  const emptySet = new Set(emptyIds)
  const busy = new Set<string>()
  const records = new Map(
    sessionIds.map((id, i) => [
      id,
      {
        sessionId: id,
        provider: 'codex',
        location: {
          kind: 'local',
          workspaceId: `wt-${i}`,
          executionHostId: 'local',
          wslDistro: null
        },
        lease: { runtimeFence: 1 }
      }
    ])
  )
  const cutsById = new Map<string, HostUsageLimitCut>(
    sessionIds.map((id) => [
      id,
      {
        turnItemId: 'turn-1',
        resetsAt: RESET,
        turnEndedAt: NOW - 1000,
        chain: 0,
        fence: 1
      }
    ])
  )
  const sessions = new Map<string, MockSession>()
  const wakes: string[] = []
  let conversationOpens = 0

  const readMetadata = io
    ? io.wrap('sql', (sessionId: string) => ({
        kind: 'metadata' as const,
        queueWaitingCount: emptySet.has(sessionId) ? 0 : 1
      }))
    : (sessionId: string) => ({
        kind: 'metadata' as const,
        queueWaitingCount: emptySet.has(sessionId) ? 0 : 1
      })

  const openConversation = io
    ? io.wrap('rpc', async (id: string) => {
        conversationOpens += 1
        const session: MockSession = {
          child: null,
          journal: {
            queuedMessages: {
              mailRelease: undefined,
              get releasedMailTurn() {
                if (this.mailRelease && !this.mailRelease.current()) {
                  this.mailRelease = undefined
                }
                return this.mailRelease?.limit
              },
              waitingCount: () => (emptySet.has(id) ? 0 : 1),
              pauses: async () => []
            }
          }
        }
        sessions.set(id, session)
        return session
      })
    : async (id: string) => {
        conversationOpens += 1
        const session: MockSession = {
          child: null,
          journal: {
            queuedMessages: {
              mailRelease: undefined,
              get releasedMailTurn() {
                if (this.mailRelease && !this.mailRelease.current()) {
                  this.mailRelease = undefined
                }
                return this.mailRelease?.limit
              },
              waitingCount: () => (emptySet.has(id) ? 0 : 1),
              pauses: async () => []
            }
          }
        }
        sessions.set(id, session)
        return session
      }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: perf harness supplies the host-background collaborators exercised by usage-limit sweeps.
  const context = {
    deps: {
      journalDatabase: {
        readOnly: false,
        isSessionActive: (id: string) => busy.has(id),
        onSessionCommit: () => () => {},
        ensureSessionEpoch: async () => 'epoch-1',
        readers: {
          database: async ({ kind }: { kind: string }) => ({
            kind,
            sessionIds: kind === 'usage-limit-chats' ? sessionIds : []
          }),
          point: async ({
            sessionId,
            operation
          }: {
            sessionId: string
            operation: { kind: string }
          }) => {
            if (operation.kind === 'metadata') {
              return readMetadata(sessionId)
            }
            if (
              operation.kind === 'usage-limit-sweep-cut' ||
              operation.kind === 'usage-limit-cut'
            ) {
              return { kind: operation.kind, cut: cutsById.get(sessionId) ?? null }
            }
            return { kind: operation.kind }
          }
        }
      },
      store: {
        hostId: 'local',
        hasUnreconciledLease: () => false,
        onRecordsChanged: () => () => {},
        listVisibleSessionIds: () => [],
        listBackgroundSessionIds: () => sessionIds,
        isSessionTabVisible: () => false,
        isSessionInBackground: (id: string) => records.has(id),
        getRecord: (id: string) => records.get(id) ?? null
      },
      usageLimitAutoContinue: {
        isEnabled: () => false,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      },
      logger: { warn: () => {}, error: () => {} }
    },
    sessions,
    serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
    now: () => Date.now(),
    childWorkOpen: (id: string) => busy.has(id)
  } as unknown as StructuredAgentSessionMutationContext

  const host = {
    conversation: openConversation,
    send: async () => ({ ok: true as const }),
    queued: {
      refresh: (id: string) => {
        wakes.push(id)
        busy.add(id)
      }
    }
  }

  const limit = start(
    context,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: harness provides only the host hooks invoked by mail-hold release.
    host as unknown as Parameters<typeof start>[1],
    {
      clientDelivery: {
        publishStatus: () => {},
        readUsageLimitCut: async (id: string) => cutsById.get(id) ?? null,
        reobserveTurnEnd: async () => {}
      },
      conversationDelivery: { hasPendingWake: (id: string) => busy.has(id) },
      runtimeState: {
        hasDeliveryWork: () => false,
        hasDirectActivity: (id: string) => busy.has(id)
      }
    }
  )

  return {
    limit,
    mailIds,
    busy,
    wakes,
    opens: () => conversationOpens,
    warmColdCache: async () => {
      // UsageLimitColdCuts.readUnread drains 3 cold cuts per sweep pass.
      const passes = Math.ceil(sessionIds.length / 3)
      for (let i = 0; i < passes; i++) {
        await limit.tick()
      }
    }
  }
}

// Guards STA-32031 (#76300): shared quota resets must pace mail-hold wakes through the
// 2-per-pass / 12-restart sweep budget instead of opening and waking every limited chat in one pass.
describe('usage-limit sweep shared-reset mail-wake pacing', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('bounds SQLite metadata reads and cold conversation opens per reset pass at N=4 and N=40', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const io = countIo()
    try {
      await expectIoAtScale(
        async (size) => {
          vi.setSystemTime(NOW)
          const harness = createMailHoldSweepHarness({ mailCount: size }, io)
          await harness.warmColdCache()
          expect(harness.wakes).toEqual([])
          vi.setSystemTime(RESET + 20_000)
          return harness
        },
        async (harness) => {
          await harness.limit.tick()
          expect(harness.wakes).toHaveLength(2)
        },
        {
          n: 4,
          ceiling: { fs: 0, rpc: 2, sql: 2 },
          io,
          cleanup: (harness) => harness.limit.dispose()
        }
      )
    } finally {
      io.restore()
    }
  })

  it('enforces the 12-restart cap without starving behind empty cold chats and drains all mail once idle', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    const io = countIo()
    const harness = createMailHoldSweepHarness({ mailCount: 20, emptyCount: 4 }, io)
    try {
      const beforeWarm = io.read()
      await harness.warmColdCache()
      expect(harness.wakes).toEqual([])
      expect(io.delta(beforeWarm)).toEqual({ fs: 0, rpc: 0, sql: 0 })

      // Pass 1 after shared reset: 4 empty chats are skipped and cached; exactly 2 mail chats wake.
      vi.setSystemTime(RESET + 20_000)
      const beforePass1 = io.read()
      await harness.limit.tick()
      expect(harness.wakes).toHaveLength(2)
      expect(io.delta(beforePass1)).toEqual({ fs: 0, rpc: 2, sql: 6 })

      // Passes 2-6 wake 2 per pass up to the 12-restart cap; cached empty chats cost 0 extra SQL reads.
      const beforePasses2To6 = io.read()
      for (let pass = 2; pass <= 6; pass++) {
        vi.setSystemTime(Date.now() + 10_000)
        await harness.limit.tick()
        expect(harness.wakes).toHaveLength(pass * 2)
      }
      expect(io.delta(beforePasses2To6)).toEqual({ fs: 0, rpc: 10, sql: 10 })

      // Pass 7 holds at 12 while all 12 restarted agents remain busy.
      const beforeCapPass = io.read()
      vi.setSystemTime(Date.now() + 10_000)
      await harness.limit.tick()
      expect(harness.wakes).toHaveLength(12)
      expect(io.delta(beforeCapPass)).toEqual({ fs: 0, rpc: 0, sql: 0 })

      // Once restarted agents stay idle for >= 5 s, the remaining 8 mail chats drain at 2 per pass.
      harness.busy.clear()
      vi.setSystemTime(Date.now() + 10_000)
      await harness.limit.tick()
      expect(harness.wakes).toHaveLength(12)
      for (let pass = 1; pass <= 4; pass++) {
        vi.setSystemTime(Date.now() + 10_000)
        await harness.limit.tick()
        expect(harness.wakes).toHaveLength(12 + pass * 2)
      }
      expect(harness.opens()).toBe(20)
      expect(new Set(harness.wakes)).toEqual(new Set(harness.mailIds))
    } finally {
      harness.limit.dispose()
      io.restore()
    }
  })
})
