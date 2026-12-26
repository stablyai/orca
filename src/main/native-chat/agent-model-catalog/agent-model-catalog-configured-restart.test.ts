import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentModelCatalogSuccess } from './agent-model-catalog-entry'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { resolveAgentModelCatalogScope } from './agent-model-catalog-scope'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import { AgentModelCatalogStore } from './agent-model-catalog-store'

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
  return mkdtemp(join(tmpdir(), 'orca-catalog-restart-')).then((dir) => {
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    return dir
  })
}

function openTestPersistence(dir: string) {
  const persistence = createAgentModelCatalogFilePersistence(dir)
  onTestFinished(() => persistence.close())
  return persistence
}

it('validates differing discovery and configured stamps independently on restart', async () => {
  const seedDir = await createTempStateDir()
  const fp = 'opencode-split-stamps'
  const seedPersistence = createAgentModelCatalogFilePersistence(seedDir)
  const seed = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await seed.attachPersistence(seedPersistence)
  seed.observeInputs(fp, 'config-v1')
  seed.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  seed.observeInputs(fp, 'config-v2')
  const live = seed.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  seed.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  expect(seed.get(fp)?.inputStamp).toBe('config-v1')
  expect(seed.get(fp)?.configured?.inputStamp).toBe('config-v2')
  await seedPersistence.close()
  const clone = async () => {
    const copy = await createTempStateDir()
    await cp(seedDir, copy, { recursive: true })
    return copy
  }

  for (const [observeFirst, stamp, keepsDefault, keepsDiscovery, shouldRefresh] of [
    [true, 'config-v2', true, false, true],
    [true, 'config-v1', false, true, false],
    [false, 'config-v2', true, true, true],
    [false, 'config-v1', false, false, true]
  ] as const) {
    const restarted = new AgentModelCatalogStore({ now: () => 1_001_000 })
    if (observeFirst) {
      restarted.observeInputs(fp, stamp)
    }
    await restarted.attachPersistence(openTestPersistence(await clone()))
    if (!observeFirst) {
      restarted.observeInputs(fp, stamp)
    }
    expect(restarted.get(fp)?.configured).toEqual(
      keepsDefault ? expect.objectContaining({ modelId: 'b', inputStamp: 'config-v2' }) : null
    )
    expect(restarted.get(fp)?.inputStamp).toBe(keepsDiscovery ? 'config-v1' : undefined)
    expect(restarted.shouldRefresh(fp)).toBe(shouldRefresh)
  }
})

it('clears a hydrated default stamped A when B -> undefined -> hydrate A -> B runs without bumping revision', async () => {
  const dir = await createTempStateDir()
  const fp = 'opencode-b-gap-hydrate-a-b'
  const firstPersistence = createAgentModelCatalogFilePersistence(dir)
  const first = new AgentModelCatalogStore({ now: () => 1_000_000 })
  await first.attachPersistence(firstPersistence)
  first.observeInputs(fp, 'config-a')
  first.recordSuccess(fp, 'opencode', { origin: 'probe', models: models(['a', 'b']) }, 'discovery')
  const live = first.recordSuccess(
    fp,
    'opencode',
    { origin: 'live-session', models: models(['a', 'b']) },
    'live'
  )
  first.recordConfiguredDefault(fp, { modelId: 'b', effort: 'high' }, live?.live)
  await firstPersistence.close()

  const second = new AgentModelCatalogStore({ now: () => 1_001_000 })
  second.observeInputs(fp, 'config-b')
  const revAfterB = second.inputRevision()
  second.observeInputs(fp, undefined)
  await second.attachPersistence(openTestPersistence(dir))
  expect(second.get(fp)?.configured).toMatchObject({ modelId: 'b', inputStamp: 'config-a' })

  second.observeInputs(fp, 'config-b')
  expect(second.get(fp)?.configured).toBeNull()
  expect(second.inputRevision()).toBe(revAfterB)
  second.recordConfiguredDefault(fp, { modelId: 'a', effort: 'low' }, live?.live, revAfterB)
  expect(second.get(fp)?.configured).toMatchObject({ modelId: 'a', effort: 'low' })
})

it('returns null from account-scoped recovery fallback when a newer observation superseded the snapshot', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1_000_000 })
  const recoverGate = Promise.withResolvers<null>()
  let call = 0
  const deps = {
    store,
    probes: {
      claude: {
        resolve: (_home: unknown, _cwd: string, lookup: string) => {
          call += 1
          if (lookup === 'recover') {
            return recoverGate.promise.then(() => {
              throw new Error('transient')
            })
          }
          return Promise.resolve({ inputStamp: call === 1 ? 'config-v1' : 'config-v2' })
        }
      }
    }
  } as unknown as AgentModelCatalogServiceDeps
  const home = { variable: 'CLAUDE_CONFIG_DIR', path: '/account' } as const
  const baseParams = {
    agent: 'claude',
    workspacePath: '/project',
    relistRequested: () => true,
    onRecover: () => {}
  }

  const staleScope = resolveAgentModelCatalogScope(deps, baseParams, undefined, 'claude-fp', home)
  await vi.waitFor(() => expect(call).toBe(2))
  await resolveAgentModelCatalogScope(
    deps,
    { ...baseParams, savedOnly: true, relistRequested: () => false },
    undefined,
    'claude-fp',
    home
  )
  recoverGate.resolve(null)
  expect(await staleScope).toBeNull()
})
