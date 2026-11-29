import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { resolveHiddenProbeCwd } from '../../lib/hidden-probe-cwd'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import {
  agentModelCatalogFingerprint,
  agentModelCatalogScopeFingerprint
} from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import {
  AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS,
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const HOME = { variable: 'CODEX_HOME', path: '/account' }

const models = (ids: readonly string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

function createTempStateDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-catalog-ttl-')).then((dir) => {
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    return dir
  })
}

function createHarness(options: {
  agent: 'codex' | 'antigravity'
  now: () => number
  persistenceTtlMs?: number
  inputStamp?: () => string | undefined
  complete?: () => boolean
  listedModels?: readonly string[]
}) {
  const { agent, now, persistenceTtlMs } = options
  const store = new AgentModelCatalogStore({ now, persistenceTtlMs })
  const listed = options.listedModels ?? ['model-a', 'model-b']
  const runs: string[] = []
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: agent, cwd },
    ...(options.inputStamp ? { inputStamp: options.inputStamp() } : {}),
    run: async () => {
      runs.push(cwd)
      return {
        origin: 'probe',
        models: models(listed),
        ...(agent === 'codex' ? { complete: options.complete ? options.complete() : true } : {})
      }
    }
  }))
  const probe: AgentModelCatalogProbe = Object.assign(
    async () => ({
      origin: 'probe' as const,
      models: models(listed),
      ...(agent === 'codex' ? { complete: options.complete ? options.complete() : true } : {})
    }),
    { resolve }
  )
  const record = agentSessionRecordFixture({
    sessionId: 'chat-1',
    provider: agent,
    accountHome: HOME,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder'
    }
  })
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => agentSessionConversationView(record),
    getRecord: (id): AgentSessionRecord | undefined => (id === 'chat-1' ? record : undefined),
    drivesRecord: () => true,
    resolveAccountHome: async () => HOME,
    workspaceMayOverrideDefaultModel: async () => false,
    hasChatRecords: (candidate) => candidate === agent,
    probes: { [agent]: probe }
  })
  onTestFinished(() => service.stop())
  const base = agentModelCatalogFingerprint({ agent, accountHome: HOME, wslDistro: null })
  const listIn = resolveHiddenProbeCwd()
  const fingerprint =
    agent === 'codex'
      ? agentModelCatalogScopeFingerprint(base, listIn, { command: agent, cwd: listIn })
      : base
  return { store, service, runs, resolve, base, fingerprint }
}

it('fresh persisted entry with matching inputStamp skips dueEntries and prewarm discovery probes', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS - 1
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await second.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  const loaded = second.store.get(second.fingerprint)
  expect(loaded).not.toBeNull()
  expect(loaded?.inputStamp).toBe('stamp-v1')
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(false)
  expect(second.store.probeDue(second.fingerprint)).toBe(false)
  expect(second.store.verified(loaded!)).toBe(true)

  await second.service.prewarm()
  expect(second.runs).toHaveLength(0)

  const read = await second.service.read({ agent: 'codex', waitForListing: true })
  expect(read.origin).toBe('probe')
  expect(read.origin !== 'unknown' ? read.models.map((m) => m.id) : []).toEqual([
    'model-a',
    'model-b'
  ])
  expect(second.runs).toHaveLength(0)
})

it('fresh persisted non-independent catalog skips prewarm probe when inputStamp matches', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await first.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 60_000
  const second = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await second.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(false)
  await second.service.prewarm()
  expect(second.runs).toHaveLength(0)
})

it('expired persistence TTL triggers discovery during prewarm and respects configurable TTL', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  await first.service.prewarm()
  await first.store.flushPersistence()

  clock.now += AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS
  const expiredDefault = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await expiredDefault.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(expiredDefault.store.shouldRefresh(expiredDefault.fingerprint)).toBe(true)
  await expiredDefault.service.prewarm()
  expect(expiredDefault.runs).toHaveLength(1)

  const customTtl = createHarness({
    agent: 'codex',
    now: () => 1_000_000 + 5_000,
    persistenceTtlMs: 5_000,
    inputStamp: () => 'stamp-v1'
  })
  await customTtl.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(customTtl.store.shouldRefresh(customTtl.fingerprint)).toBe(true)
})

it('incomplete or missing-discovery persisted entries still enter dueEntries and probe', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const incomplete = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    complete: () => false
  })
  await incomplete.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  await incomplete.service.prewarm()
  expect(incomplete.runs).toHaveLength(1)
  await incomplete.store.flushPersistence()

  clock.now += 1_000
  const reloadIncomplete = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    complete: () => true
  })
  await reloadIncomplete.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(reloadIncomplete.store.shouldRefresh(reloadIncomplete.fingerprint)).toBe(true)
  await reloadIncomplete.service.prewarm()
  expect(reloadIncomplete.runs).toHaveLength(1)

  const liveOnlyDir = await createTempStateDir()
  const liveStore = new AgentModelCatalogStore({ now: () => clock.now })
  await liveStore.attachPersistence(createAgentModelCatalogFilePersistence(liveOnlyDir))
  liveStore.recordSuccess(
    'agy-fp',
    'antigravity',
    { models: models(['a']), origin: 'live-session' },
    'live'
  )
  await liveStore.flushPersistence()

  const reloadLiveOnly = new AgentModelCatalogStore({ now: () => clock.now + 1_000 })
  await reloadLiveOnly.attachPersistence(createAgentModelCatalogFilePersistence(liveOnlyDir))
  expect(reloadLiveOnly.shouldRefresh('agy-fp')).toBe(true)
})

it('changed inputStamp invalidates fresh persisted catalog and triggers discovery', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  await first.service.prewarm()
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v2',
    listedModels: ['model-a', 'model-c']
  })
  await second.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(false)

  await second.service.prewarm()
  expect(second.runs).toHaveLength(1)
  expect(second.store.get(second.fingerprint)?.inputStamp).toBe('stamp-v2')
  expect(second.store.get(second.fingerprint)?.models.map((m) => m.id)).toEqual([
    'model-a',
    'model-c'
  ])
})

it('legacy persisted row without inputStamp refreshes once, persists inputStamp, and skips subsequent probes', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }
  const base = agentModelCatalogFingerprint({ agent: 'codex', accountHome: HOME, wslDistro: null })
  const listIn = resolveHiddenProbeCwd()
  const fingerprint = agentModelCatalogScopeFingerprint(base, listIn, {
    command: 'codex',
    cwd: listIn
  })

  await writeFile(
    join(dir, 'agent-model-catalog.json'),
    JSON.stringify({
      version: 3,
      entries: [
        {
          agent: 'codex',
          fingerprint,
          discovered: {
            models: models(['model-a', 'model-b']),
            origin: 'probe',
            at: clock.now,
            complete: true
          },
          live: null
        }
      ]
    })
  )

  clock.now += 1_000
  const firstRestart = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await firstRestart.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(firstRestart.store.get(fingerprint)?.inputStamp).toBeUndefined()
  expect(firstRestart.store.shouldRefresh(fingerprint)).toBe(false)

  await firstRestart.service.prewarm()
  expect(firstRestart.runs).toHaveLength(1)
  expect(firstRestart.store.get(fingerprint)?.inputStamp).toBe('stamp-v1')
  await firstRestart.store.flushPersistence()

  clock.now += 1_000
  const secondRestart = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await secondRestart.store.attachPersistence(createAgentModelCatalogFilePersistence(dir))
  expect(secondRestart.store.get(fingerprint)?.inputStamp).toBe('stamp-v1')
  await secondRestart.service.prewarm()
  expect(secondRestart.runs).toHaveLength(0)
})
