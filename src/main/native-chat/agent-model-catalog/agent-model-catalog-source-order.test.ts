import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import {
  acpListingCoverage,
  requireAcpModelListingForRelease
} from '../../acp/discovery/acp-model-discovery-policy'
import { ACP_LAUNCH_SPECS } from '../../acp/launch/acp-launch-registry'
import { AcpStructuredOptions } from '../../acp/options/acp-structured-options'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import {
  AgentModelCatalogStore,
  type AgentModelCatalogLiveListing
} from './agent-model-catalog-store'

const LEVELS: Record<string, string[]> = {
  base: ['low', 'high'],
  custom: ['low', 'max'],
  other: ['medium']
}

const select = (id: string, category: string, currentValue: string, values: string[]) => ({
  id,
  name: id,
  category,
  type: 'select' as const,
  currentValue,
  options: values.map((value) => ({ value, name: value, description: `about ${value}` }))
})

// OMP offers thinking levels for the running model only.
const configOptions = (current: string, ids: string[]) => [
  select('model', 'model', current, ids),
  select('thinking', 'thought_level', LEVELS[current][0], LEVELS[current])
]

function launchSpec(agent: string) {
  const spec = ACP_LAUNCH_SPECS.find((candidate) => candidate.agent === agent)
  if (!spec) {
    throw new Error(`no launch spec for ${agent}`)
  }
  return spec
}

function openChat(ids: string[], agent = 'omp') {
  const chat = new AcpStructuredOptions(launchSpec(agent).dialect)
  chat.adoptSession({ configOptions: configOptions('base', ids) }, 'new')
  return {
    start: (kept = false) => chat.modelListing.start(kept),
    relist: (current: string, listed = ids) => {
      chat.adoptConfigOptions(configOptions(current, listed))
      return chat.modelListing.update()
    }
  }
}

async function openCatalog(agent: string, version: string) {
  const { modelDiscovery } = launchSpec(agent)
  const release = { status: 'ready', version }
  const coverage = acpListingCoverage(
    requireAcpModelListingForRelease(agent, agent, modelDiscovery, release),
    version
  )
  const dir = await mkdtemp(join(tmpdir(), 'orca-catalog-order-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  let now = 1000
  const restart = async () => {
    const persistence = createAgentModelCatalogFilePersistence(dir)
    // Registered after its directory, so it closes first: Windows cannot remove an open database.
    onTestFinished(() => persistence.close())
    const store = new AgentModelCatalogStore({ now: () => now++ })
    await store.attachPersistence(persistence)
    store.observeInputs('fp', 'same-inputs')
    return store
  }
  let store = await restart()
  const ids = () => store.get('fp')?.models.map((model) => model.id)
  return {
    save: () => store.flushPersistence(),
    restart: async () => {
      await store.flushPersistence()
      store = await restart()
      return ids()
    },
    discover: (listed: string[]) => {
      const models = listed.map((id) => ({
        id,
        label: id,
        isDefault: false,
        efforts: [],
        effortsKnown: false as const
      }))
      const configured = { model: 'base', effort: 'low' }
      const listing = { origin: 'probe' as const, models, configured, ...coverage }
      store.recordSuccess('fp', agent, listing, 'discovery')
      return ids()
    },
    report: ({ configuredDefault, ...listing }: AgentModelCatalogLiveListing) => {
      const saved = store.recordSuccess('fp', agent, { ...listing, origin: 'live-session' }, 'live')
      if (configuredDefault !== undefined) {
        store.recordConfiguredDefault('fp', configuredDefault, saved?.live)
      }
      return ids()
    },
    efforts: (id: string) =>
      store
        .get('fp')
        ?.models.find((model) => model.id === id)
        ?.efforts.map((effort) => effort.value)
  }
}

const ALL = ['base', 'custom', 'other']
const FRESH = ['base', 'other']

it('keeps a newer OMP discovery when a running chat relists its old models', async () => {
  const catalog = await openCatalog('omp', '19.8.9')
  const old = openChat(ALL)
  catalog.discover(ALL)
  expect(catalog.report(old.start())).toEqual(ALL)
  expect(catalog.discover(FRESH)).toEqual(FRESH)
  expect(await catalog.restart()).toEqual(FRESH)

  // A kept agent lists again when the restarted app reattaches it.
  expect(catalog.report(openChat(ALL).start(true))).toEqual(FRESH)
  expect(catalog.report(old.relist('base'))).toEqual(FRESH)
  expect(catalog.report(old.relist('custom'))).toEqual(FRESH)
  expect(catalog.report(old.relist('other'))).toEqual(FRESH)
  expect(catalog.efforts('other')).toEqual(['medium'])
  expect(await catalog.restart()).toEqual(FRESH)
  expect(catalog.efforts('other')).toEqual(['medium'])
  expect(catalog.report(openChat(ALL).start(true))).toEqual(FRESH)

  expect(catalog.report(openChat(FRESH).start())).toEqual(FRESH)
  expect(catalog.report(old.relist('base'))).toEqual(FRESH)
  expect(await catalog.restart()).toEqual(FRESH)

  // New evidence still wins: changed IDs, whether reported live or found on reattach, or a new chat.
  expect(catalog.report(old.relist('base', ['base', 'custom']))).toEqual(['base', 'custom'])
  expect(catalog.report(openChat(ALL).start(true))).toEqual(ALL)
  catalog.discover(FRESH)
  expect(catalog.report(openChat(ALL).start())).toEqual(ALL)

  // Discovery wins again with the list it already had, so only the order needs saving.
  await catalog.save()
  expect(catalog.discover(FRESH)).toEqual(FRESH)
  expect(await catalog.restart()).toEqual(FRESH)
})

it('restores the full Antigravity list after a repeated short discovery', async () => {
  const catalog = await openCatalog('antigravity', '1.0.0')
  catalog.discover(ALL)
  catalog.discover(['base'])
  catalog.report(openChat(ALL, 'antigravity').start())
  await catalog.save()
  expect(catalog.discover(['base'])).toEqual(ALL)
  expect(await catalog.restart()).toEqual(ALL)
})

it.each([
  // Its account-wide discovery leaves out project models.
  ['kilo', '1.0.0'],
  // Their sessions open before every provider has listed its models.
  ['opencode', '2.4.1'],
  ['opencode2', '2.4.1'],
  ['omp', '19.2.1']
])('restores models a chat reported that %s %s discovery leaves out', async (agent, version) => {
  const catalog = await openCatalog(agent, version)
  const chat = openChat(FRESH, agent)
  catalog.discover(FRESH)
  expect(catalog.report(chat.start())).toEqual(FRESH)
  expect(catalog.report(chat.relist('base', ALL))).toEqual(ALL)
  expect(catalog.discover(FRESH)).toEqual(FRESH)
  expect(catalog.report(chat.relist('custom', ALL))).toEqual(ALL)

  // Discovery has nothing new to save, so its turn on top does not outlast a restart.
  await catalog.save()
  expect(catalog.discover(FRESH)).toEqual(FRESH)
  expect(await catalog.restart()).toEqual(ALL)

  catalog.discover(FRESH)
  expect(catalog.report(openChat(ALL, agent).start(true))).toEqual(ALL)
})
