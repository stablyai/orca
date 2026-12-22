import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createCodexModelCatalogProbe } from './codex-model-catalog-probe'
import {
  harness,
  ids
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'

const MINUTE = 60_000
const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function createTempCodexHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-probe-'))
  tempDirs.push(dir)
  return dir
}

async function writeModelsCache(home: string, atMs: number, body = '{"models":[]}'): Promise<void> {
  const cachePath = join(home, 'models_cache.json')
  await writeFile(cachePath, body)
  const timestamp = new Date(atMs)
  await utimes(cachePath, timestamp, timestamp)
}

function modelRow(id: string, isDefault = false) {
  return {
    model: id,
    displayName: id,
    isDefault,
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Balanced' }]
  }
}

function createProbeHarness(options: {
  home: string
  now: () => number
  onSession: (method: string, home: string) => unknown
}) {
  const probe = createCodexModelCatalogProbe({
    now: options.now,
    resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
    resolveEnvironment: async () => ({}),
    runSession: async (_invocation, body) =>
      body({
        request: async (method) => options.onSession(method, options.home),
        notify: () => {}
      })
  })
  return {
    probe,
    runInStore: (store: AgentModelCatalogStore, fingerprint = 'codex-fp') =>
      store.refresh(fingerprint, 'codex', async (selected, owner, publish) => {
        const resolved = await probe.resolve!(
          { variable: 'CODEX_HOME', path: options.home },
          options.home,
          'recover',
          owner
        )
        store.observeInputs(fingerprint, resolved.inputStamp)
        return resolved.run(owner.signal, owner, selected, publish)
      })
  }
}

describe('codex-model-catalog-probe input stamp', () => {
  it('answers a new workspace from the warm listing after trust changes but relists for model changes', async () => {
    const home = await createTempCodexHome()
    const config = join(home, 'config.toml')
    const { probe } = createProbeHarness({ home, now: Date.now, onSession: () => ({}) })
    const { service, resolve, resolveScope, runs } = harness('codex', {
      resolveAccountHome: async () => ({ variable: 'CODEX_HOME', path: home })
    })
    resolve.mockImplementation(async (...args) => ({
      ...(await probe.resolve!(...args)),
      run: (await resolveScope(...args)).run
    }))
    const first = { agent: 'codex', workspacePath: join(home, 'first') }
    const next = { agent: 'codex', workspacePath: join(home, 'next') }
    await writeFile(config, 'model = "gpt-a"\n')
    await service.demand(first)
    const trust = `\n[projects.${JSON.stringify(next.workspacePath)}]\ntrust_level = "trusted"\n`
    await writeFile(config, `model = "gpt-a"\n${trust}`)
    const reopened = await service.demandAndRead(next)
    expect(ids(reopened)).toEqual(['gpt-a', 'gpt-b', 'gpt-c'])
    await service.demand(next)
    expect(runs).toHaveLength(1)

    await writeFile(config, `model = "gpt-b"\n${trust}`)
    await service.demand(next)
    expect(runs).toHaveLength(2)
  })

  it('keeps other project fields and malformed config in the stamp', async () => {
    const home = await createTempCodexHome()
    const { probe } = createProbeHarness({ home, now: Date.now, onSession: () => ({}) })
    const stamp = async (body: string) => {
      await writeFile(join(home, 'config.toml'), `[projects."/next"]\n${body}`)
      return (await probe.resolve!({ variable: 'CODEX_HOME', path: home }, home, 'snapshot'))
        .inputStamp
    }
    const trusted = 'trust_level = "trusted"\n'
    const untrusted = 'trust_level = "untrusted"\n'
    const before = await stamp(`${trusted}provider = "a"`)
    expect(await stamp(`${untrusted}provider = "a"`)).toBe(before)
    expect(await stamp(`${trusted}provider = "b"`)).not.toBe(before)
    expect(await stamp(`${trusted}bad = [`)).not.toBe(await stamp(`${untrusted}bad = [`))
  })

  it('restamps when the model_catalog_json file changes and keeps the stamp for identical bytes', async () => {
    const home = await createTempCodexHome()
    const catalog = join(home, 'models.json')
    await writeFile(join(home, 'config.toml'), 'model_catalog_json = "models.json"\n')
    const { probe } = createProbeHarness({ home, now: Date.now, onSession: () => ({}) })
    const stamp = async () =>
      (await probe.resolve!({ variable: 'CODEX_HOME', path: home }, home, 'recover')).inputStamp

    await writeFile(catalog, '{"models":["alpha"]}')
    const before = await stamp()
    await writeFile(catalog, '{"models":["alpha","beta"]}')
    const changed = await stamp()
    await writeFile(catalog, '{"models":["alpha","beta"]}')

    expect(changed).not.toBe(before)
    expect(await stamp()).toBe(changed)
  })
})

describe('codex-model-catalog-probe offline bundled fallback handling', () => {
  it('preserves cached account models and backs off when an expired re-list falls back to bundled models', async () => {
    const home = await createTempCodexHome()
    let now = 10_000_000
    let online = true
    let listedModels = [modelRow('gpt-bundled', true), modelRow('gpt-account-beta')]

    const { runInStore } = createProbeHarness({
      home,
      now: () => now,
      onSession: async (method) => {
        if (method === 'account/read') {
          return {
            account: { type: 'chatgpt', email: 'dev@example.com', planType: 'pro' },
            requiresOpenaiAuth: true
          }
        }
        if (method === 'config/read') {
          return { config: { model: 'gpt-bundled' } }
        }
        if (method === 'model/list') {
          if (online) {
            await writeModelsCache(home, now, JSON.stringify({ fetched_at: now }))
          }
          return { data: listedModels, nextCursor: null }
        }
        return {}
      }
    })

    const store = new AgentModelCatalogStore({ now: () => now })
    await runInStore(store)
    const initialVerifiedAt = now
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-beta'
    ])
    expect(store.get('codex-fp')?.verifiedAt).toBe(initialVerifiedAt)

    // 15 minutes pass; models_cache.json is now > 5 minutes old and network drops.
    now += 15 * MINUTE
    online = false
    listedModels = [modelRow('gpt-bundled', true)]
    expect(store.probeDue('codex-fp')).toBe(true)

    await runInStore(store)

    // Previously cached account-side models stay intact and verifiedAt is not stamped.
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-beta'
    ])
    expect(store.get('codex-fp')?.verifiedAt).toBe(initialVerifiedAt)
    expect(store.hasActiveFailure('codex-fp')).toBe(true)
    expect(store.probeDue('codex-fp')).toBe(false)

    // Exponential backoff caps at 15 minutes across repeated offline attempts.
    const expectedHolds = [
      AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
      AGENT_MODEL_CATALOG_FAILURE_TTL_MS * 2,
      AGENT_MODEL_CATALOG_FAILURE_TTL_MS * 4,
      AGENT_MODEL_CATALOG_FAILURE_TTL_MS * 8,
      AGENT_MODEL_CATALOG_FAILURE_TTL_MS * 16,
      AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS,
      AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS
    ]
    for (const holdMs of expectedHolds) {
      now += holdMs - 1
      expect(store.probeDue('codex-fp')).toBe(false)
      now += 1
      expect(store.probeDue('codex-fp')).toBe(true)
      await runInStore(store)
      expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
        'gpt-bundled',
        'gpt-account-beta'
      ])
    }

    // Coming back online replaces the catalog, stamps verifiedAt, and resets backoff.
    now += AGENT_MODEL_CATALOG_MAX_FAILURE_TTL_MS
    online = true
    listedModels = [modelRow('gpt-bundled', true), modelRow('gpt-account-gamma')]
    await runInStore(store)
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-gamma'
    ])
    expect(store.get('codex-fp')?.verifiedAt).toBe(now)
    expect(store.hasActiveFailure('codex-fp')).toBe(false)
    expect(store.probeDue('codex-fp')).toBe(false)
  })

  it('accepts genuine server-side model removals when models_cache.json is freshly updated', async () => {
    const home = await createTempCodexHome()
    let now = 20_000_000
    let listedModels = [modelRow('gpt-current', true), modelRow('gpt-deprecated')]

    const { runInStore } = createProbeHarness({
      home,
      now: () => now,
      onSession: async (method) => {
        if (method === 'account/read') {
          return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        }
        if (method === 'config/read') {
          return { config: {} }
        }
        if (method === 'model/list') {
          await writeModelsCache(home, now, JSON.stringify({ models: listedModels.length }))
          return { data: listedModels, nextCursor: null }
        }
        return {}
      }
    })

    const store = new AgentModelCatalogStore({ now: () => now })
    await runInStore(store)
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-current',
      'gpt-deprecated'
    ])

    now += 15 * MINUTE
    listedModels = [modelRow('gpt-current', true)]
    await runInStore(store)

    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual(['gpt-current'])
    expect(store.get('codex-fp')?.verifiedAt).toBe(now)
    expect(store.hasActiveFailure('codex-fp')).toBe(false)
  })

  it('accepts a listing backed by a fresh (< 5 min) models_cache.json without rewriting it', async () => {
    const home = await createTempCodexHome()
    const now = 30_000_000
    await writeModelsCache(home, now - 2 * MINUTE)

    const { runInStore } = createProbeHarness({
      home,
      now: () => now,
      onSession: (method) => {
        if (method === 'account/read') {
          return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        }
        if (method === 'config/read') {
          return { config: {} }
        }
        if (method === 'model/list') {
          return { data: [modelRow('gpt-remote', true)], nextCursor: null }
        }
        return {}
      }
    })

    const store = new AgentModelCatalogStore({ now: () => now })
    await runInStore(store)
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual(['gpt-remote'])
    expect(store.get('codex-fp')?.verifiedAt).toBe(now)
    expect(store.hasActiveFailure('codex-fp')).toBe(false)
  })

  it('serves bundled models on an offline cold start without retry spam and upgrades once online', async () => {
    const home = await createTempCodexHome()
    let now = 40_000_000
    let online = false

    const { runInStore } = createProbeHarness({
      home,
      now: () => now,
      onSession: async (method) => {
        if (method === 'account/read') {
          return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        }
        if (method === 'config/read') {
          return { config: {} }
        }
        if (method === 'model/list') {
          if (online) {
            await writeModelsCache(home, now)
            return {
              data: [modelRow('gpt-bundled', true), modelRow('gpt-account-beta')],
              nextCursor: null
            }
          }
          return { data: [modelRow('gpt-bundled', true)], nextCursor: null }
        }
        return {}
      }
    })

    const store = new AgentModelCatalogStore({ now: () => now })
    await runInStore(store)

    // Cold start still shows bundled models immediately, unverified, with bounded hold.
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual(['gpt-bundled'])
    expect(store.get('codex-fp')?.verifiedAt).toBeUndefined()
    expect(store.hasActiveFailure('codex-fp')).toBe(true)
    expect(store.probeDue('codex-fp')).toBe(false)

    now += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
    expect(store.probeDue('codex-fp')).toBe(true)
    online = true
    await runInStore(store)

    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-beta'
    ])
    expect(store.get('codex-fp')?.verifiedAt).toBe(now)
    expect(store.hasActiveFailure('codex-fp')).toBe(false)
  })

  it('detects offline fallback when account/read fails with an RPC error and models_cache.json stays stale', async () => {
    const home = await createTempCodexHome()
    let now = 50_000_000
    let online = true

    const { runInStore } = createProbeHarness({
      home,
      now: () => now,
      onSession: async (method) => {
        if (method === 'account/read') {
          if (!online) {
            throw new Error('workspace routing discovery failed')
          }
          return { account: { type: 'chatgpt' }, requiresOpenaiAuth: true }
        }
        if (method === 'config/read') {
          return { config: {} }
        }
        if (method === 'model/list') {
          if (online) {
            await writeModelsCache(home, now)
            return {
              data: [modelRow('gpt-bundled', true), modelRow('gpt-account-only')],
              nextCursor: null
            }
          }
          return { data: [modelRow('gpt-bundled', true)], nextCursor: null }
        }
        return {}
      }
    })

    const store = new AgentModelCatalogStore({ now: () => now })
    await runInStore(store)
    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-only'
    ])

    now += 15 * MINUTE
    online = false
    await runInStore(store)

    expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual([
      'gpt-bundled',
      'gpt-account-only'
    ])
    expect(store.hasActiveFailure('codex-fp')).toBe(true)
  })

  it.each([
    {
      label: 'API-key auth without models_cache.json',
      account: { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
      config: {},
      staleCache: false
    },
    {
      label: 'API-key auth with a leftover stale models_cache.json',
      account: { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
      config: {},
      staleCache: true
    },
    {
      label: 'custom provider (requiresOpenaiAuth: false)',
      account: { account: null, requiresOpenaiAuth: false },
      config: {},
      staleCache: false
    },
    {
      label: 'ChatGPT auth with explicit local model_catalog_json',
      account: { account: { type: 'chatgpt' }, requiresOpenaiAuth: true },
      config: { model_catalog_json: '/tmp/custom-models.json' },
      staleCache: false
    }
  ])(
    'does not enter failure hold or retry spam for $label',
    async ({ account, config, staleCache }) => {
      const home = await createTempCodexHome()
      let now = 60_000_000
      if (staleCache) {
        await writeModelsCache(home, now - 30 * MINUTE)
      }

      const { runInStore } = createProbeHarness({
        home,
        now: () => now,
        onSession: (method) => {
          if (method === 'account/read') {
            return account
          }
          if (method === 'config/read') {
            return { config }
          }
          if (method === 'model/list') {
            return { data: [modelRow('gpt-bundled', true)], nextCursor: null }
          }
          return {}
        }
      })

      const store = new AgentModelCatalogStore({ now: () => now })
      await runInStore(store)

      expect(store.get('codex-fp')?.models.map((m) => m.id)).toEqual(['gpt-bundled'])
      expect(store.get('codex-fp')?.verifiedAt).toBe(now)
      expect(store.hasActiveFailure('codex-fp')).toBe(false)

      // Stays verified for the full 15-minute TTL with zero premature retries.
      now += 15 * MINUTE - 1
      expect(store.probeDue('codex-fp')).toBe(false)
    }
  )
})
