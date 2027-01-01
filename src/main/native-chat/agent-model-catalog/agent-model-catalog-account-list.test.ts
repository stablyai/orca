import { expect, it, vi } from 'vitest'
import { readClaudeCatalogObservation } from '../../claude/model-catalog/claude-model-catalog-observation'
import { acpModelCatalogStampWithConfig } from '../../acp/discovery/acp-model-catalog-input-stamp'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { createStructuredAgentEnvironmentResolvers } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { StructuredAgentModelCatalogDeps } from '../../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import { seedAccountList } from './agent-model-catalog-account-list'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import type { AgentModelCatalogServiceDeps } from './agent-model-catalog-service-contract'
import { AgentModelCatalogStore, type AgentModelCatalogSuccess } from './agent-model-catalog-store'

const models = (ids: string[]): AgentModelCatalogSuccess['models'] =>
  ids.map((id, index) => ({ id, label: id, isDefault: index === 0, efforts: [] }))

const signedIn: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: true,
  models: models(['claude-sonnet', 'gateway-model'])
}
const signedOut: AgentModelCatalogSuccess = {
  origin: 'probe',
  complete: true,
  models: models(['claude-sonnet']),
  unavailable: { reason: 'notSignedIn', account: 'system' }
}

function recordProbe(store: AgentModelCatalogStore, success: AgentModelCatalogSuccess): void {
  store.recordSuccess('exact', 'claude', success, 'discovery')
}

function seed(store: AgentModelCatalogStore): void {
  seedAccountList(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seedAccountList reads only deps.store.
    { store } as unknown as AgentModelCatalogServiceDeps,
    { exact: true, fingerprint: 'exact', base: 'base', accountListing: true },
    'claude'
  )
}

it('keeps a chat default through a miss but rejects settings first observed after launch', () => {
  const store = new AgentModelCatalogStore()
  const launch = store.captureCatalogInputs()
  launch.observe('account', 'before')
  const lookup = store.captureCatalogInputs()

  store.observeInputs('account', undefined)
  expect(lookup.observe('account', 'before')).toBe(false)
  expect(launch.currentLaunchDefault('account')).toBe(true)

  const delayed = store.captureCatalogInputs()
  delayed.observe('account', 'after', undefined, true)
  expect(delayed.currentDefault('account')).toBe(false)
  expect(launch.currentDefault('account')).toBe(false)
  delayed.observe('cold', 'first', undefined, true)
  expect(delayed.currentLaunchDefault('cold')).toBe(false)
  delayed.release()
  lookup.release()
  launch.release()
})

it('seeds the account list from what a signed-out probe reported, never from a listing it only kept', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  store.observeInputs('exact', 'setup')
  recordProbe(store, signedIn)
  recordProbe(store, signedOut)

  expect(store.get('exact')?.unavailable).toBe(true)
  expect(store.get('exact')?.models.map((model) => model.id)).toEqual([
    'claude-sonnet',
    'gateway-model'
  ])
  seed(store)
  expect(store.get('base')).toBeNull()

  recordProbe(store, { ...signedOut, models: models(['claude-sonnet', 'newer-model']) })
  seed(store)
  expect(store.get('base')?.models.map((model) => model.id)).toEqual([
    'claude-sonnet',
    'newer-model'
  ])
})

it.each([
  ['the sign-in reply', 'orca-signin-discovery'],
  ['the settings reply', 'orca-model-settings']
])('keeps an outdated Claude list outdated when a probe ends without %s', async (_name, lost) => {
  let now = 1_000_000
  const store = new AgentModelCatalogStore({ now: () => now })
  store.observeInputs('exact', 'setup')
  recordProbe(store, signedIn)
  store.observeInputs('exact', 'changed')
  const replies = new Map<string, unknown>([
    ['orca-model-discovery', { models: [{ value: 'claude-sonnet' }] }],
    ['orca-model-settings', { applied: {}, effective: {} }],
    ['orca-signin-discovery', { account: { tokenSource: 'none' } }]
  ])
  replies.delete(lost)
  await store.refresh('exact', 'claude', async () =>
    readClaudeCatalogObservation(replies, {}, 'system')
  )

  const kept = store.get('exact')!
  expect(kept.models.map((model) => model.id)).toEqual(['claude-sonnet', 'gateway-model'])
  expect(store.verified(kept)).toBe(false)
  seed(store)
  expect(store.get('base')).toBeNull()
  expect(store.probeDue('exact')).toBe(false)
  now += 15 * 60_000
  expect(store.probeDue('exact')).toBe(true)
})

it('keeps the unavailable verdict until a probe reads the account, even in an incomplete listing', async () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  const incomplete = { ...signedOut, complete: false, unavailable: undefined }
  recordProbe(store, signedIn)
  recordProbe(store, signedOut)
  await store.refresh('exact', 'claude', async () => ({ ...incomplete, accountKnown: false }))

  expect(store.get('exact')?.unavailable).toBe(true)
  expect(store.failure('exact')?.unavailable).toEqual({ reason: 'notSignedIn', account: 'system' })
  seed(store)
  expect(store.get('base')).toBeNull()

  // Older CLIs never report a complete listing, so signing in must not wait for one.
  await store.refresh('exact', 'claude', async () => ({ ...incomplete, accountKnown: true }))
  expect(store.get('exact')?.unavailable).toBeUndefined()
  expect(store.failure('exact')).toBeNull()
})

it('clears an ordinary failure on a settled incomplete listing', () => {
  const store = new AgentModelCatalogStore({ now: () => 1000 })
  store.probeFailed('exact', 'claude', new Error('timed out'))
  expect(store.failure('exact')).not.toBeNull()

  recordProbe(store, { origin: 'probe', complete: false, models: models(['claude-sonnet']) })
  expect(store.failure('exact')).toBeNull()
})

it.each([
  {
    order: 'folder first',
    readers: ['/workspace', undefined],
    runs: ['/workspace'],
    answers: [{ models: [{ id: 'folder-model' }] }, { models: [{ id: 'folder-model' }] }]
  },
  {
    order: 'account first',
    readers: [undefined, '/workspace'],
    runs: ['', '/workspace'],
    answers: [{ origin: 'unknown', listingInProgress: true }, { models: [{ id: 'folder-model' }] }]
  },
  {
    order: 'folder, then a chat in the home folder',
    readers: ['/workspace', '/test-home'],
    runs: ['/workspace'],
    answers: [{ models: [{ id: 'folder-model' }] }, { models: [{ id: 'folder-model' }] }]
  }
])('gives a folder reader its own list and lets an account reader join it: $order', async (row) => {
  const store = new AgentModelCatalogStore()
  const started = Promise.withResolvers<void>()
  const listed = Promise.withResolvers<void>()
  const runs: string[] = []
  const list = async (folder: string) => {
    runs.push(folder)
    started.resolve()
    await listed.promise
    return { ...signedIn, models: models([folder ? 'folder-model' : 'account-model']) }
  }
  const service = createAgentModelCatalogService({
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'XDG_DATA_HOME', path: '/account' }),
    probes: {
      kilo: Object.assign(async () => list(''), {
        resolve: async (_home: unknown, folder: string) => ({
          identity: folder,
          ...(await acpModelCatalogStampWithConfig(KILO_LAUNCH_SPEC, {
            command: '/test-home/kilo',
            prefixArgs: [],
            env: {},
            homePath: '/test-home',
            workspace: folder
          })),
          run: () => list(folder)
        })
      })
    }
  })
  try {
    const [first, second] = row.readers.map((workspacePath) => ({
      agent: 'kilo',
      waitForListing: true,
      workspacePath
    }))
    const firstRead = service.read(first)
    await started.promise
    const secondRead = service.read(second)
    await service.demandAndRead({ ...second, waitForListing: undefined })
    listed.resolve()
    expect(await Promise.all([firstRead, secondRead])).toMatchObject(row.answers)
    expect(runs).toEqual(row.runs)
  } finally {
    listed.resolve()
    await service.stop()
  }
})

it('skips Claude catalog prewarm on darwin while still listing on linux, win32, and explicit darwin reads', async () => {
  const deps: StructuredAgentModelCatalogDeps = {
    stateDirectory: '/test-state',
    resolveWorkspacePath: async () => '/test-workspace',
    resolveLaunchArgs: () => [],
    resolveClaudeAuthPolicy: () => ({ account: 'system' })
  }
  const environment = createStructuredAgentEnvironmentResolvers({
    resolveEnvironment: async () => ({})
  })
  const runForPlatform = async (platform: NodeJS.Platform) => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    try {
      const discovery = structuredAgentRuntimeMetadata('claude')!.modelCatalog({
        deps,
        environment
      })
      if (discovery.kind !== 'probe') {
        throw new Error('expected Claude model catalog probe')
      }
      let runs = 0
      const service = createAgentModelCatalogService({
        store: new AgentModelCatalogStore(),
        getConversation: () => undefined,
        getRecord: () => undefined,
        drivesRecord: () => true,
        resolveAccountHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/test-claude' }),
        hasChatRecords: (agent) => agent === 'claude',
        probes: {
          claude: async () => {
            runs += 1
            return signedIn
          }
        },
        listsOnDemand: discovery.listsOnDemand ? new Set(['claude']) : new Set()
      })
      try {
        await service.prewarm()
        const afterPrewarm = { runs, snapshot: service.snapshot({ agent: 'claude' }) }
        const explicit =
          platform === 'darwin'
            ? await service.read({ agent: 'claude', waitForListing: true })
            : undefined
        return { afterPrewarm, explicit, runs }
      } finally {
        await service.stop()
      }
    } finally {
      platformSpy.mockRestore()
    }
  }

  const darwin = await runForPlatform('darwin')
  expect(darwin.afterPrewarm.runs).toBe(0)
  expect(darwin.afterPrewarm.snapshot.origin).toBe('unknown')
  expect(darwin.runs).toBe(1)
  expect(darwin.explicit).toMatchObject({
    origin: 'probe',
    models: [{ id: 'claude-sonnet' }, { id: 'gateway-model' }]
  })

  const linux = await runForPlatform('linux')
  expect(linux.afterPrewarm.runs).toBe(1)
  expect(linux.afterPrewarm.snapshot).toMatchObject({
    origin: 'probe',
    models: [{ id: 'claude-sonnet' }, { id: 'gateway-model' }]
  })

  const win32 = await runForPlatform('win32')
  expect(win32.afterPrewarm.runs).toBe(1)
  expect(win32.afterPrewarm.snapshot).toMatchObject({
    origin: 'probe',
    models: [{ id: 'claude-sonnet' }, { id: 'gateway-model' }]
  })
})
