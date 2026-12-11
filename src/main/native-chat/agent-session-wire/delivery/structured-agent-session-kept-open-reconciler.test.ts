import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  installProviderRelayRoute,
  installProviderRelayRunGate,
  providerRelayRunLiveness,
  type ProviderRelayRunLiveness,
  type ProviderRelayRunRecord
} from '../../../provider-relay/app-provider-relays'
import type * as AppProviderRelays from '../../../provider-relay/app-provider-relays'
import {
  beginProviderRelayRunAsk,
  noteProviderRelayRunVerdict
} from '../../../provider-relay/provider-relay-launch-inventory'
import { providerRelayRunGate } from '../../../provider-relay/provider-relay-run-liveness'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import { hostTestAttachParams } from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionKeptOpens } from './structured-agent-session-kept-open-reconciler'

vi.mock('../../../provider-relay/app-provider-relays', async (importOriginal) => {
  const actual = await importOriginal<typeof AppProviderRelays>()
  return {
    ...actual,
    providerRelayRunLiveness: vi.fn(actual.providerRelayRunLiveness)
  }
})

const SESSION = 'kept-open-dispose-session'
const journals = createTrackedJournalOpener()
const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(providerRelayRunLiveness).mockReset()
  installProviderRelayRoute(null)
  installProviderRelayRunGate(null)
  await journals.closeAll()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function relayRecord(sessionId: string): ProviderRelayRunRecord {
  return {
    sessionId,
    provider: 'codex',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed',
      relayId: 'relay-1',
      daemon: { instance: 'daemon-start-1', pid: 101, startedAtMs: 1 },
      agent: { hostId: 'host', pid: 1001, processStartTimeMs: 1, spawnToken: 'spawn-1' }
    }
  }
}

async function openTestSession(sessionId: string): Promise<StructuredAgentSessionHostSession> {
  const root = await mkdtemp(join(tmpdir(), 'orca-kept-open-reconciler-'))
  roots.push(root)
  const journal = await journals.open({
    identity: {
      sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: root,
    now: () => 1_800_000_000_000
  })
  return {
    journal,
    params: hostTestAttachParams(null),
    child: null
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

it('does not settle or start work when retry liveness resolves gone after dispose', async () => {
  const session = await openTestSession(SESSION)
  const record = relayRecord(SESSION)
  const sessions = new Map<string, StructuredAgentSessionHostSession>([[SESSION, session]])
  noteProviderRelayRunVerdict(SESSION, beginProviderRelayRunAsk(SESSION), 'unknown')

  const liveness = deferred<ProviderRelayRunLiveness>()
  vi.mocked(providerRelayRunLiveness).mockReturnValueOnce(liveness.promise)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

  let serializeCalls = 0
  let trackStartCalls = 0
  const settle = vi.fn(async () => {})
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: (_id, task) => {
      serializeCalls += 1
      return task()
    },
    trackStart: (start) => {
      trackStartCalls += 1
      return start
    },
    record: (id) => (id === SESSION ? record : null),
    fence: () => 1,
    settle,
    logger: { warn: () => {} }
  })

  keptOpens.adopted(SESSION, session)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(providerRelayRunLiveness).toHaveBeenCalledTimes(1)

  keptOpens.dispose()
  liveness.resolve('gone')
  await flushMicrotasks()

  expect(trackStartCalls).toBe(0)
  expect(serializeCalls).toBe(0)
  expect(settle).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not settle when a queued serialized settle runs after dispose', async () => {
  const session = await openTestSession(SESSION)
  const record = relayRecord(SESSION)
  const sessions = new Map<string, StructuredAgentSessionHostSession>([[SESSION, session]])
  noteProviderRelayRunVerdict(SESSION, beginProviderRelayRunAsk(SESSION), 'unknown')

  vi.mocked(providerRelayRunLiveness).mockResolvedValueOnce('gone')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })

  const releaseSerialize = deferred<void>()
  let serializeCalls = 0
  const settle = vi.fn(async () => {})
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: async (_id, task) => {
      serializeCalls += 1
      await releaseSerialize.promise
      return task()
    },
    trackStart: (start) => start,
    record: (id) => (id === SESSION ? record : null),
    fence: () => 1,
    settle,
    logger: { warn: () => {} }
  })

  keptOpens.adopted(SESSION, session)
  await vi.advanceTimersByTimeAsync(2_000)
  await flushMicrotasks()
  expect(serializeCalls).toBe(1)

  keptOpens.dispose()
  releaseSerialize.resolve()
  await flushMicrotasks()

  expect(settle).not.toHaveBeenCalled()
})

it('does not settle when a run gate liveness check resolves gone after dispose', async () => {
  const session = await openTestSession(SESSION)
  const record = relayRecord(SESSION)
  const sessions = new Map<string, StructuredAgentSessionHostSession>([[SESSION, session]])
  noteProviderRelayRunVerdict(SESSION, beginProviderRelayRunAsk(SESSION), 'unknown')

  installProviderRelayRoute({
    current: async () => null,
    all: async () => [],
    appVersion: 'test',
    idleStopMs: () => null
  })
  const liveness = deferred<ProviderRelayRunLiveness>()
  vi.mocked(providerRelayRunLiveness).mockReturnValueOnce(liveness.promise)

  const settle = vi.fn(async () => {})
  const keptOpens = new StructuredAgentSessionKeptOpens({
    sessions,
    serialize: (_id, task) => task(),
    trackStart: (start) => start,
    record: (id) => (id === SESSION ? record : null),
    fence: () => 1,
    settle,
    logger: { warn: () => {} }
  })

  keptOpens.adopted(SESSION, session)
  const gatePromise = providerRelayRunGate(SESSION, 'unknown')
  expect(providerRelayRunLiveness).toHaveBeenCalledTimes(1)

  keptOpens.dispose()
  liveness.resolve('gone')

  await expect(gatePromise).resolves.toBe('gone')
  expect(settle).not.toHaveBeenCalled()
})
