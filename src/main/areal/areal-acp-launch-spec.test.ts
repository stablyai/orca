import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { acpModelCatalogInputStamp } from '../acp/discovery/acp-model-catalog-input-stamp'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { parseResumeInvocations } from '../ai-vault/structured-sessions/history-row-ownership-lookup'
import { optionRefreshHost } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-option-refresh.test-fixture'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { AREAL_LAUNCH_SPEC as spec } from './areal-acp-launch-spec'

function parseModels(stdout: string) {
  const discovery = spec.modelDiscovery
  if (discovery.kind !== 'command') {
    throw new Error('Expected command discovery')
  }
  return discovery.parse(stdout)
}

const listing = JSON.stringify({
  defaultModel: 'local:alpha',
  models: [
    {
      id: 'local:alpha',
      providerId: 'local',
      name: 'Alpha',
      reasoningEfforts: ['default', 'low', 'high'],
      available: true
    },
    { id: 'local:beta', providerId: 'local', name: 'Beta', reasoningEfforts: [], available: true },
    {
      id: 'remote:unconfigured',
      providerId: 'remote',
      name: 'unconfigured',
      reasoningEfforts: ['default'],
      available: false
    }
  ]
})

it('preserves qualified ids and per-model efforts, excluding unconfigured providers', () => {
  expect(parseModels(listing)).toEqual([
    {
      id: 'local:alpha',
      label: 'Alpha',
      isDefault: true,
      efforts: [
        { value: 'default', label: 'Model default' },
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    },
    { id: 'local:beta', label: 'Beta', isDefault: false, efforts: [] }
  ])
  expect(parseModels('{"models":[')).toEqual([])
})

it('retains the listed efforts for an inactive model while the live model has none', async () => {
  const host = optionRefreshHost({
    provider: 'areal',
    options: { model: 'local:beta' },
    definition: acpStructuredAgentDefinition(spec)
  })
  host.models = parseModels(listing)
  host.live = {
    current: { model: 'local:beta' },
    models: [
      { id: 'local:alpha', label: 'Alpha', isDefault: false, efforts: [], effortsKnown: false },
      { id: 'local:beta', label: 'Beta', isDefault: false, efforts: [] }
    ]
  }
  expect((await host.read()).models).toMatchObject([
    { id: 'local:alpha', efforts: [{ value: 'default' }, { value: 'low' }, { value: 'high' }] },
    { id: 'local:beta', efforts: [] }
  ])
})

it('pins the selected home and strips both permission overrides before spawn', async () => {
  const home = join(tmpdir(), 'agent')
  const inherited = { AREAL_HARNESS_HOME: home, ASK_PERMISSIONS: 'false' }
  const account = await spec.account.resolve({ launchEnv: inherited, stateDirectory: tmpdir() })
  const env = spec.account.environment(account, { AREAL_HARNESS_PERMISSION_MODE: 'YOLO' })
  const envToDelete = spec.scrubEnvironment?.(env, inherited)
  expect(resolveProviderChildEnv({ env, envToDelete }, inherited)).toEqual({
    AREAL_HARNESS_HOME: home
  })
})

it('invalidates the model listing when an explicit config changes and tracks the service vault', async () => {
  const homePath = await mkdtemp(join(tmpdir(), 'areal-'))
  try {
    const config = join(homePath, 'selected.toml')
    const service = join(homePath, 'service')
    const env = { AREAL_HARNESS_CONFIG: ` ${config} `, AREAL_HARNESS_SERVICE_HOME: ` ${service} ` }
    const stamp = () =>
      acpModelCatalogInputStamp(spec, {
        command: process.execPath,
        prefixArgs: [],
        env,
        homePath,
        workspace: homePath
      })
    expect(spec.modelConfigFiles?.({ homePath, env, directory: homePath })).toContain(
      join(service, 'host', 'vault-slots')
    )
    await writeFile(config, 'name = "alpha"')
    const before = await stamp()
    await writeFile(config, 'name = "bravo"')
    expect(await stamp()).not.toBe(before)
  } finally {
    await rm(homePath, { recursive: true, force: true })
  }
})

it('guards explicit resumes but leaves prompt text after -- alone', () => {
  for (const command of ['areal-harness -r abc', 'areal-harness --resume=abc']) {
    expect(parseResumeInvocations(command)).toMatchObject([{ provider: 'areal', target: 'abc' }])
  }
  expect(parseResumeInvocations('areal --resume abc')).toEqual([])
  expect(parseResumeInvocations('areal-harness -- --resume abc')).toEqual([])
})
