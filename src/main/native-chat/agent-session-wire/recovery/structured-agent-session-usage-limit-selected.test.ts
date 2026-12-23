import { expect, it } from 'vitest'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import {
  HOST_TEST_NOW as NOW,
  hostTestRestingOptionsRecord,
  HOST_TEST_RESTING_OPTIONS_CREATED_LINKS
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'

const choice = { provider: 'codex', switchedAt: NOW, usable: () => true, current: () => true }

it.each([100, 1000])('bounds pending cold restarts among %i chats', async (n) => {
  const ids = Array.from({ length: n }, (_, j) => String(j))
  const { controller, active, readCount } = chatBatch(ids)
  try {
    await controller.selected.enqueue(choice)
    expect([readCount(), active.size]).toEqual([3, 2])
    for (let pass = 2; pass <= 8; pass++) {
      await controller.tick()
      expect(active.size).toBe(Math.min(12, 2 * pass))
    }
  } finally {
    controller.dispose()
  }
})

function chatBatch(ids: string[], defer = new Set<string>()) {
  const sends: string[] = []
  const active = new Set<string>()
  const record = (id: string) => ({
    ...hostTestRestingOptionsRecord(id),
    providerHandleChain: HOST_TEST_RESTING_OPTIONS_CREATED_LINKS
  })
  let reads = 0
  const controller = new StructuredAgentSessionUsageLimitContinue({
    sessions: new Map(),
    now: () => NOW,
    agentBusy: (id) => active.has(id),
    hasLiveAgent: () => false,
    serialize: async (_id, run) => run(),
    publish: () => {},
    readLoadedCut: async () => null,
    readUsageLimitCandidates: async () => null,
    readSavedCut: async (id) => {
      reads++
      const accountHome = { variable: 'CODEX_HOME' as const, path: '/homes/a' }
      return {
        turnItemId: id,
        fence: 1,
        chain: 0,
        resetsAt: NOW + 60000,
        turnEndedAt: NOW - 1,
        launchAccount: { fence: 1, accountId: 'a', accountHome }
      }
    },
    host: {
      logger: { warn: () => {}, error: () => {} },
      launchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/homes/b' }),
      store: {
        hostId: 'local',
        getRecord: record,
        listVisibleSessionIds: () => ids,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false,
        cancelUsageLimitContinue: async (id) => record(id),
        clearUsageLimitContinueCancel: async (id) => record(id)
      }
    },
    send: async ({ envelope: { sessionId: id }, beforeRun }) => {
      if (defer.has(id)) {
        active.add(id)
      }
      await beforeRun?.()
      sends.push(id)
      active.add(id)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'test', sequence: 1 },
        value: { clientMessageId: id, queued: { messageId: id, position: 1, state: 'waiting' } }
      }
    }
  })
  return { controller, active, sends, readCount: () => reads }
}

it('drains untouched selections first and retries busy chats when room returns', async () => {
  const ids = ['one', 'two', 'three', 'four']
  const defer = new Set(ids.slice(0, 2))
  const { controller, sends, active } = chatBatch([...ids, 'max'], defer)
  try {
    const selected = controller.selected
    const list = () => selected.list('codex', NOW, choice.current)
    await list()
    const cuts = (await list()).map((row) => row.cutId)
    controller['attempts'].set('max', { identity: cuts[4].replace('max:', ''), count: 5, at: 0 })
    expect((await list()).map((row) => row.id)).toEqual(ids)
    let room = true
    await selected.enqueue({ ...choice, cutIds: new Set(cuts.slice(0, 3)), usable: () => room })
    expect(active.size).toBe(2)
    active.clear()
    await selected.enqueue({ ...choice, cutIds: new Set(cuts.slice(3)) })
    expect(sends).toEqual(['three', 'four'])
    defer.clear()
    active.clear()
    room = false
    await controller.tick()
    expect(sends).toEqual(['three', 'four'])
    room = true
    await controller.tick()
    expect(selected['pending'].has('max')).toBe(false)
    expect(sends.sort()).toEqual(ids.sort())
  } finally {
    controller.dispose()
  }
})
