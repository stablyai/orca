import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createAcpModelCatalogProbe } from '../acp/discovery/acp-model-catalog-probe'
import { createAgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { CODEBUDDY_LAUNCH_SPEC } from './codebuddy-acp-launch-spec'
import { acpListingSessionLaunch } from '../acp/discovery/acp-listing-session-launch'
import { AgentModelCatalogProbeError } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { AgentModelCatalogLegacyRelease } from '../native-chat/agent-model-catalog/agent-model-catalog-failures'
import { projectAgentModelCatalogSnapshot } from '../native-chat/agent-model-catalog/agent-model-catalog-snapshot'
import {
  finishedListingIds,
  listingVerifiedModelIds
} from '../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { codeBuddyLegacyModels } from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-codebuddy'

it('retires CodeBuddy aliases when a newer CLI fails to list or the version becomes unknown', async () => {
  const root = tmpdir()
  let version: string | null = null
  const probe = createAcpModelCatalogProbe(CODEBUDDY_LAUNCH_SPEC, {
    homePath: root,
    dataDirectory: root,
    resolveCommand: () => process.execPath,
    resolveEnvironment: async () => ({ CODEBUDDY_MODEL: 'selected' }),
    probeVersion: async () => ({ version }),
    connectSession: () => {
      throw new Error('catalog unavailable')
    }
  })
  const service = createAgentModelCatalogService({
    store: new AgentModelCatalogStore(),
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({
      variable: 'CODEBUDDY_CONFIG_DIR',
      path: join(root, 'codebuddy-test')
    }),
    probes: { codebuddy: probe },
    listsInChatFolder: new Set(['codebuddy'])
  })
  onTestFinished(() => service.stop())
  const models = async (v: string | null) => {
    version = v
    const answer = await service.read({
      agent: 'codebuddy',
      workspacePath: root,
      waitForListing: true,
      relist: true
    })
    return answer.origin === 'unknown' ? [] : answer.models.map((m) => m.id)
  }
  const aliases = ['default-model', 'fast-model', 'balanced-model', 'primary-model', 'deep-model']
  expect(await models('2.120.9')).toEqual([])
  expect(await models('2.121.0')).toEqual(aliases)
  expect(await models('2.125.4')).toEqual(aliases)
  expect(await models('2.125.5')).toEqual([])
  expect(await models('2.191.3')).toEqual([])
  expect(await models('2.125.5-rc.1')).toEqual([])
  expect(await models('2.124.0-beta.1')).toEqual([])
  expect(await models('2.123.1')).toEqual(aliases)
  expect(await models(null)).toEqual([])
  expect(await models('unknown')).toEqual([])
})

function listing(runListing: () => Promise<string>, signal?: AbortSignal, env = {}) {
  const spec = CODEBUDDY_LAUNCH_SPEC
  if (spec.modelDiscovery.kind !== 'session') {
    throw new Error('Expected session discovery')
  }
  return acpListingSessionLaunch({
    spec,
    listing: spec.modelDiscovery,
    launch: { command: process.execPath, args: [], cwd: tmpdir(), env },
    prefixArgs: [],
    sessionCwd: tmpdir(),
    resolved: {},
    signal,
    runListing
  })
}

it.each(['exit', 'timeout'] as const)(
  'still opens discovery without --model on config %s',
  async (reason) => {
    const result = await listing(async () => {
      throw new AgentModelCatalogProbeError('lookup failed', reason)
    })
    expect(result.args).toContain('--acp')
    expect(result.args).not.toContain('--model')
  }
)

it('keeps configured models and propagates cancellation during discovery', async () => {
  const read = async () => 'sample\nsample\n'
  expect((await listing(read)).args).toContain('sample')
  expect((await listing(read, undefined, { CODEBUDDY_MODEL: 'override' })).args).toContain(
    'override'
  )
  const controller = new AbortController()
  await expect(
    listing(async () => {
      controller.abort()
      throw new AgentModelCatalogProbeError('cancelled', 'stopped')
    }, controller.signal)
  ).rejects.toThrow()
})

it('keeps active compatibility choices while resolving an idle scope and withholds them during projection', () => {
  const store = new AgentModelCatalogStore()
  const agent = 'codebuddy'
  const deps = {
    store,
    getConversation: () => undefined,
    getRecord: () => undefined,
    drivesRecord: () => true,
    resolveAccountHome: async () => ({ variable: 'CODEBUDDY_CONFIG_DIR', path: tmpdir() })
  }
  const bound = {
    agent,
    identity: 'scope',
    local: true,
    current: () => true,
    fingerprint: 'scope',
    base: 'scope',
    exact: true,
    keepDefault: false
  }
  const models = codeBuddyLegacyModels()
  store.probeFailed(bound.fingerprint, agent, new AgentModelCatalogLegacyRelease(models))
  const project = (projecting?: Promise<void>) =>
    projectAgentModelCatalogSnapshot(deps, { agent }, { ...bound, projecting }, true)
  const choices = project()
  expect(choices).toMatchObject({ origin: 'compatibility', models })
  expect(finishedListingIds(choices)).toBeUndefined()
  expect(listingVerifiedModelIds(['primary-model'], choices, models)).toEqual([])
  expect(project(Promise.resolve())).toEqual({ origin: 'unknown', listingInProgress: true })
  store.expireFailures(agent)
  expect(project()).toEqual({ origin: 'unknown', listingInProgress: true })
})
