import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { acpModelCatalogInputStamp } from '../../acp/discovery/acp-model-catalog-input-stamp'
import type { AcpLaunchSpec } from '../../acp/launch/acp-launch-contract'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { KIRO_LAUNCH_SPEC } from '../../kiro/kiro-acp-launch-spec'
import { MIMO_LAUNCH_SPEC } from '../../mimo/mimo-acp-launch-spec'
import { QODER_CN_LAUNCH_SPEC } from '../../qoder-cn/qoder-cn-acp-launch-spec'
import { QWEN_CODE_LAUNCH_SPEC } from '../../qwen-code/qwen-code-acp-launch-spec'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import {
  agentModelCatalogResultFromEntry,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-entry'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import { withoutAgentModelCatalogConfiguredDefault } from './agent-model-catalog-inputs'
import { createAgentModelCatalogLiveListings } from './agent-model-catalog-live-listings'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { resolveAgentModelCatalogScope } from './agent-model-catalog-scope'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import {
  AGENT_MODEL_CATALOG_MAX_ENTRIES,
  AgentModelCatalogStore
} from './agent-model-catalog-store'

const models = (ids: readonly string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id) => ({
    id,
    label: id,
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  }))

function createTempStateDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-catalog-configured-')).then((dir) => {
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    return dir
  })
}

// Registered after its directory, so it closes first: Windows cannot remove an open database.
function openTestPersistence(dir: string) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  return persistence
}

it('keeps a chat-learned configured default across unchanged-stamp re-probes', async () => {
  const dir = await createTempStateDir()
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await store.attachPersistence(openTestPersistence(dir))
  const fp = 'opencode-account'

  store.observeInputs(fp, 'config-v1')
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)

  store.observeInputs(fp, 'config-v1')
  store.relistScope(fp)
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')

  const entry = store.get(fp)
  expect(entry?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(entry?.models.find((m) => m.id === 'b')?.isDefault).toBe(true)
  expect(agentModelCatalogResultFromEntry(entry!, true, false).listingNamesConfiguredModel).toBe(
    true
  )
})

it('clears a stale chat-learned default on observeInputs change and does not re-certify it on rediscovery', async () => {
  const dir = await createTempStateDir()
  let now = 1_000_000
  const store = new AgentModelCatalogStore({ now: () => now })
  await store.attachPersistence(openTestPersistence(dir))
  const fp = 'opencode-account'

  store.observeInputs(fp, 'config-v1')
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await store.flushPersistence()

  const before = store.get(fp)!
  expect(before.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(before.models.find((m) => m.id === 'b')?.isDefault).toBe(true)
  expect(before.models.find((m) => m.id === 'b')?.declaredDefaultEffort).toBe('high')
  expect(agentModelCatalogResultFromEntry(before, true, false).listingNamesConfiguredModel).toBe(
    true
  )

  store.observeInputs(fp, 'config-v2')
  const cleared = store.get(fp)!
  expect(cleared.configured).toBeNull()
  expect(cleared.inputStamp).toBeUndefined()
  expect(cleared.verifiedAt).toBeUndefined()
  expect(cleared.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(cleared.models.find((m) => m.id === 'b')?.defaultEffort).toBeUndefined()
  expect(cleared.models.find((m) => m.id === 'b')?.declaredDefaultEffort).toBeUndefined()
  expect(agentModelCatalogResultFromEntry(cleared, true, false).listingNamesConfiguredModel).toBe(
    false
  )
  expect(store.shouldRefresh(fp)).toBe(true)

  await store.flushPersistence()
  const persistedAfterChange = await openTestPersistence(dir).load()
  expect(persistedAfterChange.find((row) => row.fingerprint === fp)?.configured).toBeNull()

  now += 1_000
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  await store.flushPersistence()

  const rediscovered = store.get(fp)!
  expect(rediscovered.configured).toBeNull()
  expect(rediscovered.inputStamp).toBe('config-v2')
  expect(rediscovered.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(
    agentModelCatalogResultFromEntry(rediscovered, true, false).listingNamesConfiguredModel
  ).toBe(false)

  const reloaded = new AgentModelCatalogStore({ now: () => now + 1_000 })
  await reloaded.attachPersistence(openTestPersistence(dir))
  expect(reloaded.get(fp)?.configured).toBeNull()
  expect(reloaded.get(fp)?.inputStamp).toBe('config-v2')
})

it('clears a stale persisted default during restart hydration when inputStamp already changed and saves', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-account'

  const first = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await first.attachPersistence(openTestPersistence(dir))
  first.observeInputs(fp, 'config-v1')
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = first.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  first.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await first.flushPersistence()

  const second = new AgentModelCatalogStore({ now: () => 1_001_000 })
  const basePersistence = openTestPersistence(dir)
  const save = vi.fn(basePersistence.save)
  second.observeInputs(fp, 'config-v2')
  await second.attachPersistence({
    load: basePersistence.load,
    save,
    flush: basePersistence.flush
  })

  const hydrated = second.get(fp)!
  expect(hydrated.configured).toBeNull()
  expect(hydrated.inputStamp).toBeUndefined()
  expect(hydrated.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(agentModelCatalogResultFromEntry(hydrated, true, false).listingNamesConfiguredModel).toBe(
    false
  )
  expect(second.shouldRefresh(fp)).toBe(true)
  expect(save).toHaveBeenCalledTimes(1)

  await second.flushPersistence()
  const reloaded = await openTestPersistence(dir).load()
  expect(reloaded.find((row) => row.fingerprint === fp)?.configured).toBeNull()
})

it('preserves seen rows, unavailable state, and fastModeSupport when clearing a configured default', () => {
  let now = 1_000_000
  const store = new AgentModelCatalogStore({ now: () => now })
  const fp = 'antigravity-account'

  store.observeInputs(fp, 'config-v1')
  store.recordSuccess(
    fp,
    'antigravity',
    {
      origin: 'live-session',
      models: models(['a', 'b', 'seen-only']),
      fastModeSupport: { supported: true }
    },
    'live'
  )
  now += 10
  store.recordSuccess(
    fp,
    'antigravity',
    {
      origin: 'probe',
      models: models(['a', 'b']),
      unavailable: { reason: 'notSignedIn' }
    },
    'discovery'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b' })

  const before = store.get(fp)!
  expect(before.configured?.modelId).toBe('b')
  expect(before.seen?.models.map((m) => m.id)).toContain('seen-only')
  expect(before.unavailable).toBe(true)
  expect(before.fastModeSupport).toEqual({ supported: true })

  const direct = withoutAgentModelCatalogConfiguredDefault(before)
  expect(direct.configured).toBeNull()
  expect(direct.models.map((m) => m.id)).toEqual(['a', 'b', 'seen-only'])
  expect(direct.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(direct.seen).toEqual(before.seen)
  expect(direct.unavailable).toBe(true)
  expect(direct.fastModeSupport).toEqual({ supported: true })
  expect(direct.inputStamp).toBe(before.inputStamp)
  expect(direct.verifiedAt).toBe(before.verifiedAt)

  store.observeInputs(fp, 'config-v2')
  const after = store.get(fp)!
  expect(after.configured).toBeNull()
  expect(after.models.map((m) => m.id)).toEqual(['a', 'b', 'seen-only'])
  expect(after.seen).toEqual(before.seen)
  expect(after.unavailable).toBe(true)
  expect(after.fastModeSupport).toEqual({ supported: true })
})

it('persists configured: null immediately when inputStamp changes on an unverified live-only entry', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-live-only'

  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await store.attachPersistence(openTestPersistence(dir))
  store.observeInputs(fp, 'config-v1')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await store.flushPersistence()

  expect(store.get(fp)?.inputStamp).toBeUndefined()
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  store.observeInputs(fp, 'config-v2')
  expect(store.get(fp)?.configured).toBeNull()
  await store.flushPersistence()

  const reloaded = new AgentModelCatalogStore({ now: () => 1_001_000 })
  await reloaded.attachPersistence(openTestPersistence(dir))
  expect(reloaded.get(fp)?.configured).toBeNull()
})

it('keeps a live-only chat-learned default across a failed snapshot followed by the first concrete stamp', () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-cold-recover'

  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)

  store.observeInputs(fp, undefined)
  store.observeInputs(fp, 'config-v1')

  const entry = store.get(fp)!
  expect(entry.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(entry.models.find((m) => m.id === 'b')?.isDefault).toBe(true)
})

it('keeps a persisted configured default and verification across undefined snapshot and unchanged recover', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-persisted-recover'

  const first = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await first.attachPersistence(openTestPersistence(dir))
  first.observeInputs(fp, 'config-v1')
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = first.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  first.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await first.flushPersistence()

  const second = new AgentModelCatalogStore({ now: () => 1_001_000 })
  await second.attachPersistence(openTestPersistence(dir))
  second.observeInputs(fp, undefined)
  expect(second.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(second.get(fp)?.inputStamp).toBe('config-v1')
  expect(second.get(fp)?.verifiedAt).toBe(1_000_000)

  second.observeInputs(fp, 'config-v1')
  expect(second.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(second.get(fp)?.inputStamp).toBe('config-v1')
  expect(second.get(fp)?.verifiedAt).toBe(1_000_000)

  const third = new AgentModelCatalogStore({ now: () => 1_002_000 })
  third.observeInputs(fp, undefined)
  await third.attachPersistence(openTestPersistence(dir))
  expect(third.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(third.get(fp)?.inputStamp).toBe('config-v1')
  expect(third.get(fp)?.verifiedAt).toBe(1_000_000)
  expect(third.shouldRefresh(fp)).toBe(true)

  third.observeInputs(fp, 'config-v1')
  expect(third.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  third.observeInputs(fp, 'config-v2')
  expect(third.get(fp)?.configured).toBeNull()
})

it('clears a live-only configured default across concrete -> undefined -> changed concrete stamp', () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-live-only-gap'

  store.observeInputs(fp, 'config-v1')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  expect(store.get(fp)?.inputStamp).toBeUndefined()

  store.observeInputs(fp, undefined)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  store.observeInputs(fp, 'config-v1')
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  store.observeInputs(fp, undefined)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  store.observeInputs(fp, 'config-v2')
  const cleared = store.get(fp)!
  expect(cleared.configured).toBeNull()
  expect(cleared.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(cleared.models.find((m) => m.id === 'b')?.defaultEffort).toBeUndefined()
  expect(cleared.models.find((m) => m.id === 'b')?.declaredDefaultEffort).toBeUndefined()
  expect(agentModelCatalogResultFromEntry(cleared, true, false).listingNamesConfiguredModel).toBe(
    false
  )

  const fp2 = 'opencode-unavailable-probe'
  store.observeInputs(fp2, 'config-v1')
  store.observeInputs(fp2, undefined)
  store.recordSuccess(fp2, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  expect(store.get(fp2)?.inputStamp).toBeUndefined()
})

it('drops a queued live configured default write when observeInputs changes before it commits', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const session = agentSessionRecordFixture({
    sessionId: 'opencode-chat',
    provider: 'opencode',
    accountHome: { variable: 'XDG_CONFIG_HOME', path: '/account' },
    location: { workspaceId: 'ws-1', workspaceKind: 'folder' }
  })
  const fp = agentModelCatalogFingerprintForRecord(session)
  const controller = new AbortController()
  onTestFinished(() => controller.abort())

  const firstStarted = Promise.withResolvers<void>()
  const firstGate = Promise.withResolvers<boolean>()
  const secondStarted = Promise.withResolvers<void>()
  const secondGate = Promise.withResolvers<boolean>()
  let callCount = 0

  const liveListings = createAgentModelCatalogLiveListings(
    {
      store,
      getConversation: () => undefined,
      getRecord: (id) => (id === session.sessionId ? session : undefined),
      drivesRecord: () => true,
      resolveAccountHome: async () => session.accountHome!,
      recordWorkspacePath: async () => '/project',
      workspaceMayOverrideDefaultModel: () => {
        callCount += 1
        if (callCount === 1) {
          firstStarted.resolve()
          return firstGate.promise
        }
        secondStarted.resolve()
        return secondGate.promise
      }
    },
    controller.signal
  )

  store.observeInputs(fp, 'config-v1')
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)

  liveListings.recordLiveListing(session.sessionId, {
    models: models(['a', 'b']),
    configuredDefault: { modelId: 'b', effort: 'high' }
  })
  await firstStarted.promise

  store.observeInputs(fp, 'config-v2')
  expect(store.get(fp)?.configured).toBeNull()

  liveListings.recordLiveListing(session.sessionId, {
    models: models(['a', 'b']),
    configuredDefault: { modelId: 'a', effort: 'low' }
  })

  firstGate.resolve(false)
  await secondStarted.promise
  expect(store.get(fp)?.configured).toBeNull()
  expect(store.get(fp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(false)

  secondGate.resolve(false)
  await vi.waitFor(() =>
    expect(store.get(fp)?.configured).toMatchObject({ modelId: 'a', effort: 'low' })
  )
})

it('preserves persisted concrete stamp across undefined-before-hydration and interim unstamped discovery', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-persisted-gap'

  const first = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await first.attachPersistence(openTestPersistence(dir))
  first.observeInputs(fp, 'config-v1')
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = first.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  first.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await first.flushPersistence()

  const second = new AgentModelCatalogStore({ now: () => 1_001_000 })
  second.observeInputs(fp, undefined)
  await second.attachPersistence(openTestPersistence(dir))
  second.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  expect(second.get(fp)?.inputStamp).toBeUndefined()
  expect(second.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  second.observeInputs(fp, 'config-v2')
  const cleared = second.get(fp)!
  expect(cleared.configured).toBeNull()
  expect(cleared.models.find((m) => m.id === 'b')?.isDefault).toBe(false)

  const third = new AgentModelCatalogStore({ now: () => 1_002_000 })
  third.observeInputs(fp, undefined)
  await third.attachPersistence(openTestPersistence(dir))
  third.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  expect(third.get(fp)?.inputStamp).toBeUndefined()

  third.observeInputs(fp, 'config-v1')
  expect(third.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
})

it('keeps the configured-default revision fence valid after stamp-cache eviction', () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-evicted-fence'

  store.observeInputs(fp, 'config-v1')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  const staleRev = store.inputRevision()
  store.observeInputs(fp, 'config-v2')

  for (let i = 0; i <= AGENT_MODEL_CATALOG_MAX_ENTRIES; i += 1) {
    store.observeInputs(`evict-stale-${i}`, 'other')
  }
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live, staleRev)
  expect(store.get(fp)?.configured).toBeNull()

  const validRev = store.inputRevision()
  expect(validRev).toBeGreaterThan(0)
  for (let i = 0; i <= AGENT_MODEL_CATALOG_MAX_ENTRIES; i += 1) {
    store.observeInputs(`evict-valid-${i}`, 'other')
  }
  store.recordConfiguredDefault(fp, { modelId: 'a', effort: 'low' }, live?.live, validRev)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'a', effort: 'low' })
})

it('drops a folder-kept live default report when observeInputs changes during sessionCatalogKey await', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const session = agentSessionRecordFixture({
    sessionId: 'opencode-folder-chat',
    provider: 'opencode',
    accountHome: { variable: 'XDG_CONFIG_HOME', path: '/account' },
    location: { workspaceId: 'ws-1', workspaceKind: 'folder' }
  })
  const folderFp = agentModelCatalogFingerprintForRecord(session, '/project')
  const controller = new AbortController()
  onTestFinished(() => controller.abort())

  const firstFolderStarted = Promise.withResolvers<void>()
  const firstFolderGate = Promise.withResolvers<string | null>()
  const secondOverrideStarted = Promise.withResolvers<void>()
  const secondOverrideGate = Promise.withResolvers<boolean>()
  let folderCalls = 0
  let overrideCalls = 0

  const liveListings = createAgentModelCatalogLiveListings(
    {
      store,
      listsInChatFolder: new Set(['opencode']),
      getConversation: () => undefined,
      getRecord: (id) => (id === session.sessionId ? session : undefined),
      drivesRecord: () => true,
      resolveAccountHome: async () => session.accountHome!,
      recordWorkspacePath: () => {
        folderCalls += 1
        if (folderCalls === 1) {
          firstFolderStarted.resolve()
          return firstFolderGate.promise
        }
        return Promise.resolve('/project')
      },
      workspaceMayOverrideDefaultModel: () => {
        overrideCalls += 1
        if (overrideCalls === 1) {
          return Promise.resolve(false)
        }
        secondOverrideStarted.resolve()
        return secondOverrideGate.promise
      }
    },
    controller.signal
  )

  store.observeInputs(folderFp, 'config-v1')
  store.recordSuccess(
    folderFp,
    'opencode',
    { origin: 'probe', models: models(['a', 'b']) },
    'discovery'
  )
  const live = store.recordSuccess(
    folderFp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(folderFp, { modelId: 'b', effort: 'high' }, live?.live)

  liveListings.recordLiveListing(session.sessionId, {
    models: models(['a', 'b']),
    configuredDefault: { modelId: 'b', effort: 'high' }
  })
  await firstFolderStarted.promise

  store.observeInputs(folderFp, 'config-v2')
  expect(store.get(folderFp)?.configured).toBeNull()

  liveListings.recordLiveListing(session.sessionId, {
    models: models(['a', 'b']),
    configuredDefault: { modelId: 'a', effort: 'low' }
  })

  firstFolderGate.resolve('/project')
  await secondOverrideStarted.promise
  expect(store.get(folderFp)?.configured).toBeNull()
  expect(store.get(folderFp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(false)

  secondOverrideGate.resolve(false)
  await vi.waitFor(() =>
    expect(store.get(folderFp)?.configured).toMatchObject({ modelId: 'a', effort: 'low' })
  )
})

it('keeps last concrete stamp for live-only entries across stamp-cache eviction', () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-live-evicted-stamp'

  store.observeInputs(fp, 'config-v1')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  expect(store.get(fp)?.inputStamp).toBeUndefined()
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

  for (let i = 0; i <= AGENT_MODEL_CATALOG_MAX_ENTRIES; i += 1) {
    store.observeInputs(`evict-stamp-${i}`, 'other')
  }

  store.observeInputs(fp, 'config-v2')
  expect(store.get(fp)?.configured).toBeNull()
})

it('does not reject an unchanged fingerprint after unrelated concrete changes evict changedRevisions', () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-unchanged'

  store.observeInputs(fp, 'config-v1')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  const capturedRev = store.inputRevision()

  for (let i = 0; i <= AGENT_MODEL_CATALOG_MAX_ENTRIES + 1; i += 1) {
    const other = `other-changed-${i}`
    store.observeInputs(other, 'v1')
    store.observeInputs(other, 'v2')
  }

  store.recordConfiguredDefault(fp, { modelId: 'a', effort: 'low' }, live?.live, capturedRev)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'a', effort: 'low' })
})

it('matches command-kind account-scoped ACP input stamps across prewarm and workspace reads', async () => {
  const home = await createTempStateDir()
  const workspace = await createTempStateDir()
  const configFiles = vi.fn(({ directory }: { directory: string }) => [join(directory, 'cfg.json')])
  const baseSpec = {
    modelConfigFiles: configFiles
  } as unknown as AcpLaunchSpec
  const accountScopedSpec = {
    ...baseSpec,
    modelDiscovery: {
      kind: 'command',
      args: ['models'],
      parse: () => [],
      listingNamesConfiguredModel: false
    }
  } as unknown as AcpLaunchSpec
  const folderScopedSpec = {
    ...baseSpec,
    modelDiscovery: {
      kind: 'command',
      args: ['models'],
      parse: () => [],
      listingNamesConfiguredModel: false,
      otherReleasesListInSession: true
    }
  } as unknown as AcpLaunchSpec

  const baseInput = { command: 'fake-cli', prefixArgs: [] as const, env: {}, homePath: home }
  const prewarmAccount = await acpModelCatalogInputStamp(accountScopedSpec, {
    ...baseInput,
    workspace: ''
  })
  const chatAccount = await acpModelCatalogInputStamp(accountScopedSpec, {
    ...baseInput,
    workspace
  })
  expect(chatAccount).toBe(prewarmAccount)

  const prewarmFolder = await acpModelCatalogInputStamp(folderScopedSpec, {
    ...baseInput,
    workspace: ''
  })
  const chatFolder = await acpModelCatalogInputStamp(folderScopedSpec, {
    ...baseInput,
    workspace
  })
  expect(chatFolder).not.toBe(prewarmFolder)
})

it.each([
  ['kilo', KILO_LAUNCH_SPEC],
  ['kiro', KIRO_LAUNCH_SPEC],
  ['qwen-code', QWEN_CODE_LAUNCH_SPEC],
  ['mimo-code', MIMO_LAUNCH_SPEC],
  ['qoder-cn', QODER_CN_LAUNCH_SPEC]
] as const)(
  'preserves the chat-learned default for %s across alternating prewarm and workspace reads',
  async (agent, spec) => {
    const home = await createTempStateDir()
    const workspace = await createTempStateDir()
    await writeFile(join(workspace, 'opencode.json'), '{"model":"project-only"}')
    await writeFile(join(workspace, 'settings.json'), '{"model":"project-only"}')
    const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
    const fp = `${agent}-account`
    const baseInput = { command: 'fake-cli', prefixArgs: [] as const, env: {}, homePath: home }

    const prewarmStamp = await acpModelCatalogInputStamp(spec, { ...baseInput, workspace: '' })
    store.observeInputs(fp, prewarmStamp)
    store.recordSuccess(fp, agent, { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
    const live = store.recordSuccess(
      fp,
      agent,
      { origin: 'live-session', models: models(['a', 'b']) },
      'live'
    )
    store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)

    const chatStamp = await acpModelCatalogInputStamp(spec, { ...baseInput, workspace })
    expect(chatStamp).toBe(prewarmStamp)
    store.observeInputs(fp, chatStamp)
    expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })

    const nextPrewarmStamp = await acpModelCatalogInputStamp(spec, { ...baseInput, workspace: '' })
    expect(nextPrewarmStamp).toBe(prewarmStamp)
    store.observeInputs(fp, nextPrewarmStamp)
    expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  }
)

it('clears a stale default after restart even when an unstamped discovery saved the row without inputStamp', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-unstamped-restart'
  const firstPersistence = createAgentModelCatalogFilePersistence(dir)
  const first = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await first.attachPersistence(firstPersistence)
  first.observeInputs(fp, 'config-v1')
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = first.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  first.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  first.observeInputs(fp, undefined)
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  expect(first.get(fp)?.inputStamp).toBeUndefined()
  expect(first.get(fp)?.configured?.inputStamp).toBe('config-v1')
  await firstPersistence.close()
  const cloneSnapshot = async () => {
    const copy = await createTempStateDir()
    await cp(dir, copy, { recursive: true })
    return copy
  }

  // Restart 1: attach before observing B.
  const second = new AgentModelCatalogStore({ now: () => 1_001_000 })
  await second.attachPersistence(openTestPersistence(await cloneSnapshot()))
  expect(second.get(fp)?.inputStamp).toBeUndefined()
  second.observeInputs(fp, 'config-v2')
  expect(second.get(fp)?.configured).toBeNull()
  expect(second.get(fp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(false)

  // Restart 2: observe B before attachPersistence hydrates the row.
  const third = new AgentModelCatalogStore({ now: () => 1_002_000 })
  const basePersistence = openTestPersistence(await cloneSnapshot())
  const save = vi.fn(basePersistence.save)
  third.observeInputs(fp, 'config-v2')
  await third.attachPersistence({
    load: basePersistence.load,
    save,
    flush: basePersistence.flush
  })
  expect(third.get(fp)?.configured).toBeNull()
  expect(third.get(fp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(false)
  expect(save).toHaveBeenCalledTimes(1)

  // Restart 3: unstamped discovery before observing a stamp must not falsely verify entry.inputStamp.
  const fourth = new AgentModelCatalogStore({ now: () => 1_003_000 })
  await fourth.attachPersistence(openTestPersistence(await cloneSnapshot()))
  fourth.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  expect(fourth.get(fp)?.inputStamp).toBeUndefined()
  expect(fourth.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  fourth.observeInputs(fp, 'config-v2')
  expect(fourth.get(fp)?.configured).toBeNull()
})

it('ignores out-of-order stamp observations and preserves the newer configured default', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-out-of-order'
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const basePersistence = openTestPersistence(dir)
  const save = vi.fn(basePersistence.save)
  await store.attachPersistence({
    load: basePersistence.load,
    save,
    flush: basePersistence.flush
  })

  const olderGen = store.beginInputObservation()
  const newerGen = store.beginInputObservation()

  store.observeInputs(fp, 'config-v2', newerGen)
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  const savesBeforeStale = save.mock.calls.length

  store.observeInputs(fp, 'config-v1', olderGen)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(store.get(fp)?.inputStamp).toBe('config-v2')
  expect(store.get(fp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(true)
  expect(save).toHaveBeenCalledTimes(savesBeforeStale)

  // A direct observation without a generation also fences older in-flight observations.
  const staleAfterDirect = store.beginInputObservation()
  store.observeInputs(fp, 'config-v2')
  store.observeInputs(fp, 'config-v1', staleAfterDirect)
  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(store.get(fp)?.inputStamp).toBe('config-v2')
})

it('ignores a late resolveAgentModelCatalogScope observation after a newer lookup commits', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const fp = 'opencode-scope-race'
  const olderGate = Promise.withResolvers<{ inputStamp: string }>()
  let call = 0
  const deps = {
    store,
    probes: {
      opencode: {
        resolve: () => {
          call += 1
          if (call === 1) {
            return olderGate.promise
          }
          return Promise.resolve({ inputStamp: 'config-v2' })
        }
      }
    }
  } as unknown as AgentModelCatalogServiceDeps
  const home = { variable: 'XDG_CONFIG_HOME', path: '/account' } as const
  const params = {
    agent: 'opencode',
    workspacePath: '/project',
    savedOnly: true,
    relistRequested: () => false,
    onRecover: () => {}
  }

  const olderRead = resolveAgentModelCatalogScope(deps, params, undefined, fp, home)
  await resolveAgentModelCatalogScope(deps, params, undefined, fp, home)
  store.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = store.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  store.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)

  olderGate.resolve({ inputStamp: 'config-v1' })
  expect(await olderRead).toBeNull()

  expect(store.get(fp)?.configured).toMatchObject({ modelId: 'b', effort: 'high' })
  expect(store.get(fp)?.inputStamp).toBe('config-v2')
  expect(store.get(fp)?.models.find((m) => m.id === 'b')?.isDefault).toBe(true)
})
