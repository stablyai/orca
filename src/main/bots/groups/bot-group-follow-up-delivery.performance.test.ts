import { standInDispatch } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
// Guards STA-28898 (#101063, from #69833): sending to warm-idle and cold-idle bot-group members
// skips running-request journal point reads at N and 10N; fails if mayHaveRunningTurn is reverted.
import { afterEach, expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { sendGroupTurnInMode } from './bot-group-follow-up-delivery'
import { BotGroupRuntime } from './bot-group-runtime'

const CLAUDE_HOME = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const MESSAGE: BotGroupMessage = {
  id: 'post-1',
  sequence: 1,
  groupId: 'release',
  author: { kind: 'owner' },
  text: 'Status check',
  createdAt: HOST_TEST_NOW,
  turns: []
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('skips running-request reads for warm-idle and cold-idle members at N and 10N', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
  const io = countIo()
  try {
    await expectIoAtScale(
      async (size) => {
        const db = new OrchestrationDb(':memory:')
        const runtime = { parts: { host: { requireStore: () => ({ getSettings: () => ({}) }) } } }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads settings and group store.
        const groups = new BotGroupRuntime(runtime as unknown as OrcaRuntimeService, db)
        const memberIds = Array.from({ length: size }, (_, i) => `bot-group-member-idle-${i}`)
        const warmIds = memberIds.slice(0, size / 2)
        const coldIds = memberIds.slice(size / 2)
        const rig = await createQueuedMessageTestRig({
          sessionId: memberIds[0],
          agent: 'claude',
          restartable: true,
          wrapAdapter: (scripted) => ({
            ...scripted,
            steeringMode: () => 'inject',
            dispatch: standInDispatch(async ({ sessionId, clientMessageId }) => ({
              state: 'accepted' as const,
              providerIdentity: {
                provider: 'claude' as const,
                sessionId,
                uuid: `msg-${clientMessageId}`
              }
            }))
          })
        })
        for (const sessionId of memberIds.slice(1)) {
          const envelope = {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
          const params = hostTestAttachParams(null, {
            envelope,
            provider: 'claude',
            agent: 'claude',
            providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
            accountHome: CLAUDE_HOME
          })
          expect(await rig.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
        }
        for (const sessionId of memberIds) {
          const { id, result } = rig.send('warmup', undefined, { sessionId })
          expect(await result).toMatchObject({ ok: true })
          await rig.host.waitForSendSettlement(sessionId, id, { until: 'dispatched' })
          await eventually(() => expect(rig.host.mayHaveRunningTurn(sessionId)).toBe(false))
        }
        for (const sessionId of coldIds) {
          await rig.host.releaseIdleSession(sessionId, true)
          expect(rig.host.hasSession(sessionId)).toBe(false)
        }
        expect(rig.host.loadedSessionIds()).toEqual(warmIds)
        const readers = rig.host.deps.journalDatabase.readers
        const point = readers.point.bind(readers)
        const countRunning = io.wrap('sql', point)
        const pointSpy = vi.spyOn(readers, 'point')
        pointSpy.mockImplementation((req, opt) =>
          req.operation.kind === 'running-request' ? countRunning(req, opt) : point(req, opt)
        )
        await io.settled(async () => {
          await Promise.all(warmIds.map((id) => rig.host.serialize(id, async () => {})))
          await rig.host.drainStatusWrites()
        })
        return { db, groups, rig, memberIds, pointSpy }
      },
      async ({ groups, rig, memberIds }) => {
        for (const sessionId of memberIds) {
          await rig.host.journalReads(sessionId)
          const outcome = await sendGroupTurnInMode(groups, MESSAGE, undefined, {
            kind: 'structured-session',
            host: rig.host,
            sessionId,
            callerKey: `bot-group:release:${sessionId}`,
            turn: {
              body: hostTestMessage('Status check'),
              operationId: hostTestOperationId(),
              expectedRuntimeFence: rig.store.requireWritableRecord(sessionId).lease.runtimeFence,
              personsMessage: true
            }
          })
          expect(outcome.kind).toBe('sent')
        }
        await io.settled()
      },
      {
        io,
        n: 2,
        ceiling: { fs: 0, rpc: 0, sql: 0 },
        cleanup: async ({ db, rig, pointSpy }) => {
          pointSpy.mockRestore()
          await rig.dispose()
          db.close()
        }
      }
    )
  } finally {
    io.restore()
  }
})
