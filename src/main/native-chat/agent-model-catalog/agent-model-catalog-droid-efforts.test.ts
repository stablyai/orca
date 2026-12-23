import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { structuredAgentSessionSeedCatalog } from '../../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  applyStructuredAgentSessionModelCatalog,
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../shared/agent-session/options/structured-agent-session-options'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore } from './agent-model-catalog-store'

it('restores Droid effort menus learned in different chats without probing unseen models', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-droid-efforts-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const accountHome = { variable: 'HOME', path: dir }
  const openStore = async () => {
    const persistence = createAgentModelCatalogFilePersistence(dir)
    onTestFinished(() => persistence.close())
    const store = new AgentModelCatalogStore()
    await store.attachPersistence(persistence)
    return store
  }
  const agent = 'droid'
  const fingerprint = agentModelCatalogFingerprint({ agent, accountHome, wslDistro: null })
  const listing = (current: string) =>
    ['sonnet', 'opus', 'unseen'].map((id) => {
      const row = { id, label: id, isDefault: false, efforts: [] }
      const value = id === 'sonnet' ? 'high' : 'low'
      return id === current
        ? { ...row, efforts: [{ value, label: value }] }
        : { ...row, effortsKnown: false as const }
    })
  const first = await openStore()
  for (const current of ['sonnet', 'opus']) {
    first.recordSuccess(
      fingerprint,
      agent,
      { origin: 'live-session', models: listing(current) },
      'live'
    )
  }
  await first.flushPersistence()

  const store = await openStore()
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => accountHome
  })
  onTestFinished(() => service.stop())
  const catalog = await service.read({
    agent,
    selectedModel: 'unseen',
    waitForListing: true,
    progress: false
  })
  expect(catalog.origin).toBe('live-session')
  expect(catalog.listingInProgress).toBeFalsy()
  expect(catalog.unavailable).toBeUndefined()
  expect(store.efforts.due(fingerprint, 'unseen')).toBe(false)

  const seed = structuredAgentSessionSeedCatalog(agent)
  const live = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState(agent),
    seed,
    {
      current: { model: 'opus' },
      models: listing('opus')
    }
  )
  const state = applyStructuredAgentSessionModelCatalog(live, seed, catalog, { newLaunch: false })
  expect(
    state.catalog?.models.map((row) => row.options.find((option) => option.id === 'effort')?.kind)
  ).toMatchObject([{ choices: [{ value: 'high' }] }, { choices: [{ value: 'low' }] }, undefined])
})
