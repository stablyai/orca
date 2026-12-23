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
import { AgentModelCatalogUnavailableError } from './agent-model-catalog-unavailable'
import {
  AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS,
  AgentModelCatalogStore,
  type AgentModelCatalogProbe,
  type AgentModelCatalogSuccess
} from './agent-model-catalog-store'

const HOME = { variable: 'CODEX_HOME', path: '/account' }

const models = (ids: readonly string[], withEfforts = false): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({
    id,
    label: id,
    isDefault: index === 0,
    efforts: withEfforts
      ? [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      : []
  }))

function createTempStateDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'orca-catalog-ttl-')).then((dir) => {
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

it('rechecks a catalog after a probe dies before settlement or reports an unavailable account', async () => {
  const dir = await createTempStateDir()
  const fingerprint = 'codex-account'
  const success = { origin: 'probe', models: models(['model-a']), complete: true } as const
  const restart = async () => {
    const store = new AgentModelCatalogStore()
    await store.attachPersistence(openTestPersistence(dir))
    store.observeInputs(fingerprint, 'same-inputs')
    return store
  }

  const first = await restart()
  const lifetime = new AbortController()
  const published = Promise.withResolvers<void>()
  const result = Promise.withResolvers<typeof success>()
  const pending = first.refresh(
    fingerprint,
    'codex',
    async (_targets, _owner, publish) => {
      publish?.(success, false)
      published.resolve()
      return result.promise
    },
    { lifetime: lifetime.signal }
  )
  await published.promise
  await first.flushPersistence()
  lifetime.abort()
  result.resolve(success)
  await pending

  const second = await restart()
  expect(second.probeDue(fingerprint)).toBe(true)
  await second.refresh(fingerprint, 'codex', async (_targets, _owner, publish) => {
    publish?.(success, true)
    return success
  })
  await second.flushPersistence()

  const third = await restart()
  expect(third.probeDue(fingerprint)).toBe(false)
  third.relistScope(fingerprint)
  await third.refresh(fingerprint, 'codex', async () => {
    throw new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
  })
  await third.flushPersistence()
  expect((await restart()).probeDue(fingerprint)).toBe(true)

  const recovered = await restart()
  await recovered.refresh(fingerprint, 'codex', async () => ({ ...success, accountKnown: false }))
  await recovered.flushPersistence()
  expect((await restart()).probeDue(fingerprint)).toBe(true)

  await recovered.refresh(fingerprint, 'codex', async () => success)
  recovered.forgetSeenRows([fingerprint])
  await recovered.flushPersistence()
  expect((await restart()).probeDue(fingerprint)).toBe(true)
})

function createHarness(options: {
  agent: 'claude' | 'codex' | 'antigravity'
  now: () => number
  persistenceTtlMs?: number
  inputStamp?: () => string | undefined
  complete?: () => boolean | undefined
  listedModels?: readonly string[]
  withEfforts?: boolean
  configured?: AgentModelCatalogSuccess['configured']
  unavailable?: () => AgentModelCatalogSuccess['unavailable']
}) {
  const { agent, now, persistenceTtlMs } = options
  const store = new AgentModelCatalogStore({ now, persistenceTtlMs })
  const listed = options.listedModels ?? ['model-a', 'model-b']
  const independent = agent === 'claude' || agent === 'codex'
  const runs: string[] = []
  const buildSuccess = (): AgentModelCatalogSuccess => {
    const unavailable = options.unavailable?.()
    const complete = options.complete ? options.complete() : independent ? true : undefined
    return {
      origin: 'probe',
      models: models(listed, options.withEfforts),
      ...(complete !== undefined ? { complete } : {}),
      ...(options.configured ? { configured: options.configured } : {}),
      ...(unavailable ? { unavailable } : {})
    }
  }
  const resolve = vi.fn<NonNullable<AgentModelCatalogProbe['resolve']>>(async (_home, cwd) => ({
    identity: { command: agent, cwd },
    ...(options.inputStamp ? { inputStamp: options.inputStamp() } : {}),
    run: async () => {
      runs.push(cwd)
      return buildSuccess()
    }
  }))
  const probe: AgentModelCatalogProbe = Object.assign(async () => buildSuccess(), { resolve })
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
  const fingerprint = independent
    ? agentModelCatalogScopeFingerprint(base, listIn, { command: agent, cwd: listIn })
    : base
  return { store, service, runs, resolve, base, fingerprint }
}

it('fresh persisted entry with matching inputStamp skips dueEntries and prewarm discovery probes', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS - 1
  const second = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await second.store.attachPersistence(openTestPersistence(dir))
  const loaded = second.store.get(second.fingerprint)
  expect(loaded).not.toBeNull()
  expect(loaded?.inputStamp).toBe('stamp-v1')
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(false)
  expect(second.store.probeDue(second.fingerprint)).toBe(false)
  expect(second.store.verified(loaded!)).toBe(true)

  await second.service.prewarm()
  expect(second.runs).toHaveLength(0)

  const read = await second.service.read({ agent: 'antigravity', waitForListing: true })
  expect(read.origin).toBe('probe')
  expect(read.origin !== 'unknown' ? read.models.map((m) => m.id) : []).toEqual([
    'model-a',
    'model-b'
  ])
  expect(second.runs).toHaveLength(0)

  const unobserved = createHarness({ agent: 'antigravity', now: () => clock.now })
  await unobserved.store.attachPersistence(openTestPersistence(dir))
  await unobserved.service.prewarm()
  expect(unobserved.runs).toHaveLength(1)
})

it('fresh persisted non-independent catalog skips prewarm probe when inputStamp matches', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 60_000
  const second = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await second.store.attachPersistence(openTestPersistence(dir))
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
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  await first.store.flushPersistence()

  clock.now += AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS
  const expiredDefault = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await expiredDefault.store.attachPersistence(openTestPersistence(dir))
  expect(expiredDefault.store.shouldRefresh(expiredDefault.fingerprint)).toBe(true)
  await expiredDefault.service.prewarm()
  expect(expiredDefault.runs).toHaveLength(1)

  const customTtl = createHarness({
    agent: 'codex',
    now: () => 1_000_000 + 5_000,
    persistenceTtlMs: 5_000,
    inputStamp: () => 'stamp-v1'
  })
  await customTtl.store.attachPersistence(openTestPersistence(dir))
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
  await incomplete.store.attachPersistence(openTestPersistence(dir))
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
  await reloadIncomplete.store.attachPersistence(openTestPersistence(dir))
  expect(reloadIncomplete.store.shouldRefresh(reloadIncomplete.fingerprint)).toBe(true)
  await reloadIncomplete.service.prewarm()
  expect(reloadIncomplete.runs).toHaveLength(1)

  const liveOnlyDir = await createTempStateDir()
  const liveStore = new AgentModelCatalogStore({ now: () => clock.now })
  await liveStore.attachPersistence(openTestPersistence(liveOnlyDir))
  liveStore.recordSuccess(
    'agy-fp',
    'antigravity',
    { models: models(['a']), origin: 'live-session' },
    'live'
  )
  await liveStore.flushPersistence()

  const reloadLiveOnly = new AgentModelCatalogStore({ now: () => clock.now + 1_000 })
  await reloadLiveOnly.attachPersistence(openTestPersistence(liveOnlyDir))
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
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v2',
    listedModels: ['model-a', 'model-c']
  })
  await second.store.attachPersistence(openTestPersistence(dir))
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
  await firstRestart.store.attachPersistence(openTestPersistence(dir))
  expect(firstRestart.store.get(fingerprint)?.inputStamp).toBeUndefined()
  expect(firstRestart.store.shouldRefresh(fingerprint)).toBe(true)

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
  await secondRestart.store.attachPersistence(openTestPersistence(dir))
  expect(secondRestart.store.get(fingerprint)?.inputStamp).toBe('stamp-v1')
  await secondRestart.service.prewarm()
  expect(secondRestart.runs).toHaveLength(0)
})

it('preserves configured model, effort, and declaredDefaultEffort for Claude and Codex across warm restart', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const dir = await createTempStateDir()
    const clock = { now: 1_000_000 }

    const first = createHarness({
      agent,
      now: () => clock.now,
      inputStamp: () => `${agent}-stamp-1`,
      withEfforts: true,
      configured: { model: 'model-b', effort: 'high' }
    })
    await first.store.attachPersistence(openTestPersistence(dir))
    await first.service.prewarm()
    expect(first.runs).toHaveLength(1)
    await first.store.flushPersistence()

    clock.now += 60_000
    const second = createHarness({
      agent,
      now: () => clock.now,
      inputStamp: () => `${agent}-stamp-1`,
      withEfforts: true
    })
    await second.store.attachPersistence(openTestPersistence(dir))
    await second.service.prewarm()
    expect(second.runs).toHaveLength(0)

    const loaded = second.store.get(second.fingerprint)
    expect(loaded?.configured).toMatchObject({ modelId: 'model-b', effort: 'high' })

    const read = await second.service.read({ agent, waitForListing: true })
    expect(read.origin).toBe('probe')
    if (read.origin !== 'unknown') {
      expect(read.listingNamesConfiguredModel).toBe(true)
      const picked = read.models.find((m) => m.id === 'model-b')
      expect(picked?.isDefault).toBe(true)
      expect(picked?.defaultEffort).toBe('high')
      expect(picked?.declaredDefaultEffort).toBe('high')
      expect(read.models.find((m) => m.id === 'model-a')?.isDefault).toBe(false)
    }
  }
})

it('renews persisted verification after half the TTL despite frequent unchanged discovery', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }
  const agent = 'antigravity'

  const first = createHarness({
    agent,
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  const hour = AGENT_MODEL_CATALOG_PERSISTENCE_TTL_MS / 6
  const success = { origin: 'probe', models: models(['model-a', 'model-b']) } as const
  for (let elapsed = 1; elapsed <= 3; elapsed += 1) {
    clock.now += hour
    await first.store.refresh(first.fingerprint, agent, async (_targets, _owner, publish) => {
      publish?.(success, true)
      await first.store.flushPersistence()
      return success
    })
    await first.store.flushPersistence()
    const saved = await openTestPersistence(dir).load()
    expect(saved.find((entry) => entry.fingerprint === first.fingerprint)?.verifiedAt).toBe(
      elapsed < 3 ? 1_000_000 : clock.now
    )
  }
  const renewedAt = clock.now

  clock.now += 4 * hour
  const third = createHarness({
    agent,
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await third.store.attachPersistence(openTestPersistence(dir))
  expect(third.store.get(third.fingerprint)?.verifiedAt).toBe(renewedAt)
  expect(third.store.shouldRefresh(third.fingerprint)).toBe(false)
  await third.service.prewarm()
  expect(third.runs).toHaveLength(0)
})

it('signed-out catalogs with complete model lists are not treated as verified after restart and recheck sign-in state', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }
  let signedOut = true

  const first = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    unavailable: () => (signedOut ? { reason: 'notSignedIn', account: 'system' } : undefined)
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  expect(first.store.get(first.fingerprint)?.unavailable).toBe(true)
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    unavailable: () => (signedOut ? { reason: 'notSignedIn', account: 'system' } : undefined)
  })
  await second.store.attachPersistence(openTestPersistence(dir))
  const loaded = second.store.get(second.fingerprint)
  expect(loaded?.unavailable).toBe(true)
  expect(second.store.verified(loaded!)).toBe(false)
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(true)
  expect(second.store.probeDue(second.fingerprint)).toBe(true)

  const verifiedOnlyBeforeProbe = await second.service.read({
    agent: 'codex',
    savedOnly: true,
    verifiedOnly: true
  })
  expect(verifiedOnlyBeforeProbe.origin).toBe('unknown')

  signedOut = false
  await second.service.prewarm()
  expect(second.runs).toHaveLength(1)
  const recovered = second.store.get(second.fingerprint)!
  expect(recovered.unavailable).toBeUndefined()
  expect(second.store.verified(recovered)).toBe(true)
  await second.store.flushPersistence()

  clock.now += 1_000
  const third = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await third.store.attachPersistence(openTestPersistence(dir))
  expect(third.store.get(third.fingerprint)?.unavailable).toBeUndefined()
  expect(third.store.shouldRefresh(third.fingerprint)).toBe(false)
  expect(third.store.verified(third.store.get(third.fingerprint)!)).toBe(true)
  await third.service.prewarm()
  expect(third.runs).toHaveLength(0)
})

it('incomplete signed-out probe over an older complete catalog persists unavailable and forces restart recheck', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1',
    listedModels: ['model-a'],
    complete: () => false,
    unavailable: () => ({ reason: 'notSignedIn', account: 'system' })
  })
  await second.store.attachPersistence(openTestPersistence(dir))
  const refreshRead = await second.service.read({
    agent: 'codex',
    relist: true,
    waitForListing: true
  })
  expect(second.runs).toHaveLength(1)
  expect(refreshRead.unavailable).toEqual({ reason: 'notSignedIn', account: 'system' })
  const kept = second.store.get(second.fingerprint)!
  expect(kept.models.map((m) => m.id)).toEqual(['model-a', 'model-b'])
  expect(kept.discovered?.complete).toBe(true)
  expect(kept.unavailable).toBe(true)
  await second.store.flushPersistence()

  clock.now += 1_000
  const third = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-v1'
  })
  await third.store.attachPersistence(openTestPersistence(dir))
  const reloaded = third.store.get(third.fingerprint)!
  expect(reloaded.unavailable).toBe(true)
  expect(third.store.verified(reloaded)).toBe(false)
  expect(third.store.shouldRefresh(third.fingerprint)).toBe(true)
  await third.service.prewarm()
  expect(third.runs).toHaveLength(1)
  expect(third.store.get(third.fingerprint)?.unavailable).toBeUndefined()
})

it('preserves explicit complete: false on non-independent catalog reload so incomplete rows re-probe', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1',
    complete: () => false
  })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await second.store.attachPersistence(openTestPersistence(dir))
  expect(second.store.get(second.fingerprint)?.discovered?.complete).toBe(false)
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(true)
  await second.service.prewarm()
  expect(second.runs).toHaveLength(1)
  await second.store.flushPersistence()

  clock.now += 1_000
  const third = createHarness({
    agent: 'antigravity',
    now: () => clock.now,
    inputStamp: () => 'agy-stamp-1'
  })
  await third.store.attachPersistence(openTestPersistence(dir))
  expect(third.store.shouldRefresh(third.fingerprint)).toBe(false)
  await third.service.prewarm()
  expect(third.runs).toHaveLength(0)
})

it('manual relistScope bypasses fresh persisted TTL and forces discovery', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({ agent: 'codex', now: () => clock.now, inputStamp: () => 'stamp-1' })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-1'
  })
  await second.store.attachPersistence(openTestPersistence(dir))
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(false)

  second.store.relistScope(second.fingerprint)
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(true)
  await second.service.prewarm()
  expect(second.runs).toHaveLength(1)
})

it('corrupt persisted catalog db falls back to discovery without throwing', async () => {
  const dir = await createTempStateDir()
  await writeFile(join(dir, 'agent-model-catalog.db'), 'not-a-valid-sqlite-database')

  const harness = createHarness({
    agent: 'codex',
    now: () => 1_000_000,
    inputStamp: () => 'stamp-1'
  })
  await harness.store.attachPersistence(openTestPersistence(dir))
  expect(harness.store.get(harness.fingerprint)).toBeNull()
  await harness.service.prewarm()
  expect(harness.runs).toHaveLength(1)
  expect(harness.store.get(harness.fingerprint)?.models.map((m) => m.id)).toEqual([
    'model-a',
    'model-b'
  ])
  await harness.store.flushPersistence()
})

it('preserves an inputStamp observed before hydration finishes and marks mismatched rows due', async () => {
  const dir = await createTempStateDir()
  const clock = { now: 1_000_000 }

  const first = createHarness({ agent: 'codex', now: () => clock.now, inputStamp: () => 'stamp-1' })
  await first.store.attachPersistence(openTestPersistence(dir))
  await first.service.prewarm()
  expect(first.runs).toHaveLength(1)
  await first.store.flushPersistence()

  clock.now += 1_000
  const second = createHarness({
    agent: 'codex',
    now: () => clock.now,
    inputStamp: () => 'stamp-2'
  })
  // Simulate observeInputs arriving before persistence.load() resolves.
  second.store.observeInputs(second.fingerprint, 'stamp-2')
  await second.store.attachPersistence(openTestPersistence(dir))
  expect(second.store.shouldRefresh(second.fingerprint)).toBe(true)
  await second.service.prewarm()
  expect(second.runs).toHaveLength(1)
  expect(second.store.get(second.fingerprint)?.inputStamp).toBe('stamp-2')
})

it.each(['opencode', 'opencode2', 'codex', 'pi', 'claude'])(
  'renews an expired %s listing across restart even when its models and config match',
  async (agent) => {
    const dir = await createTempStateDir()
    let now = 1_000_000
    const open = async () => {
      const store = new AgentModelCatalogStore({ now: () => now })
      const persistence = openTestPersistence(dir)
      await store.attachPersistence(persistence)
      store.observeInputs('workspace', 'same-config')
      return { store, persistence }
    }
    const listing = async () => ({
      origin: 'probe' as const,
      models: models(['fixture/model']),
      complete: true
    })
    const first = await open()
    await first.store.refresh('workspace', agent, listing)
    await first.persistence.close()

    const second = await open()
    now += 15 * 60_000 - 1
    expect(second.store.probeDue('workspace')).toBe(false)
    now++
    expect(second.store.probeDue('workspace')).toBe(true)
    await second.store.refresh('workspace', agent, listing)
    await second.persistence.close()

    const third = await open()
    expect(third.store.probeDue('workspace')).toBe(false)
    expect(third.store.get('workspace')?.verifiedAt).toBe(now)
  }
)

it('keeps an expired codex entry unchanged while its re-list reports incomplete progress', async () => {
  let now = 1_000_000
  const store = new AgentModelCatalogStore({ now: () => now })
  store.observeInputs('workspace', 'same-config')
  const listing = (ids: readonly string[], complete: boolean) => ({
    origin: 'probe' as const,
    models: models(ids),
    complete
  })
  await store.refresh('workspace', 'codex', async () => listing(['model-a'], true))
  now += 15 * 60_000
  const before = store.get('workspace')
  expect(store.probeDue('workspace')).toBe(true)

  let during: ReturnType<AgentModelCatalogStore['get']> = null
  await store.refresh('workspace', 'codex', async (_targets, _owner, publish) => {
    publish?.(listing(['model-a', 'model-new'], false), true)
    during = store.get('workspace')
    return listing(['model-a', 'model-new'], true)
  })

  // A changed entry would wake picker reads waiting for the new list before it exists.
  expect(during).toBe(before)
  expect(store.get('workspace')?.models.map((model) => model.id)).toEqual(['model-a', 'model-new'])
})

it('keeps a repeated discovery ahead of an older live menu after restart', async () => {
  const dir = await createTempStateDir()
  let now = 1000
  const store = new AgentModelCatalogStore({ now: () => now })
  const persistence = openTestPersistence(dir)
  await store.attachPersistence(persistence)
  store.observeInputs('workspace', 'same-config')
  const listing = { origin: 'probe', models: models(['kept']) } as const
  const live = { origin: 'live-session', models: models(['kept', 'removed']) } as const
  store.recordSuccess('workspace', 'omp', listing, 'discovery')
  now++
  store.recordSuccess('workspace', 'omp', live, 'live')
  await store.flushPersistence()
  now++
  store.recordSuccess('workspace', 'omp', listing, 'discovery')
  expect(store.get('workspace')?.models.map((model) => model.id)).toEqual(['kept'])
  await persistence.close()

  const [reopened] = await openTestPersistence(dir).load()
  expect(reopened.models.map((model) => model.id)).toEqual(['kept'])
})

it('close saves a catalog still waiting for its delayed write', async () => {
  const dir = await createTempStateDir()
  const store = new AgentModelCatalogStore()
  const persistence = createAgentModelCatalogFilePersistence(dir)
  await store.attachPersistence(persistence)
  store.recordSuccess(
    'agy-fp',
    'antigravity',
    { models: models(['a']), origin: 'live-session' },
    'live'
  )
  await persistence.close()

  const reloaded = new AgentModelCatalogStore()
  await reloaded.attachPersistence(openTestPersistence(dir))
  expect(reloaded.get('agy-fp')?.models.map((model) => model.id)).toEqual(['a'])
})

it('relist on a non-independent catalog re-resolves via recover instead of reusing snapshot', async () => {
  const store = new AgentModelCatalogStore()
  const lookups: string[] = []
  let activeModels = ['openai/gpt-6.2-astra']
  const probe: AgentModelCatalogProbe = Object.assign(
    async () => ({ origin: 'probe' as const, models: models(activeModels) }),
    {
      resolve: async (_home: unknown, _cwd: string, lookup = 'recover') => {
        lookups.push(lookup)
        if (lookup === 'recover') {
          activeModels = ['openai/gpt-6.2-astra', 'openai/gpt-6.3-astra']
        }
        const resolvedModels = activeModels
        return {
          identity: { command: 'pi' },
          inputStamp: 'same-shim-stamp',
          run: async () => ({ origin: 'probe' as const, models: models(resolvedModels) })
        }
      }
    }
  )
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'PI_CODING_AGENT_DIR', path: '/pi-home' }),
    probes: { pi: probe }
  })
  onTestFinished(() => service.stop())

  store.observeInputs(
    agentModelCatalogFingerprint({
      agent: 'pi',
      accountHomeVariable: 'PI_CODING_AGENT_DIR',
      accountHomePath: '/pi-home',
      wslDistro: null
    }),
    'same-shim-stamp'
  )
  store.recordSuccess(
    agentModelCatalogFingerprint({
      agent: 'pi',
      accountHomeVariable: 'PI_CODING_AGENT_DIR',
      accountHomePath: '/pi-home',
      wslDistro: null
    }),
    'pi',
    { origin: 'probe', models: models(['openai/gpt-6.2-astra']) },
    'discovery'
  )

  const refreshed = await service.read({ agent: 'pi', relist: true, waitForListing: true })
  expect(lookups).toContain('recover')
  expect(refreshed.origin === 'unknown' ? [] : refreshed.models.map((m) => m.id)).toEqual([
    'openai/gpt-6.2-astra',
    'openai/gpt-6.3-astra'
  ])
})
