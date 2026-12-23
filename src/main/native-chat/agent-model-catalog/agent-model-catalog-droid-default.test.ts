import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DROID_ACP_DIALECT } from '../../acp/acp-dialects/droid-dialect'
import { acpOptionsForLaunch } from '../../acp/options/acp-launch-options'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import { recordConfiguredDefault } from './agent-model-catalog-workspace'
import { workspaceMayOverrideDefaultModel } from './agent-project-model-override'

it('recognizes account settings when a Droid chat starts in the account home', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-droid-home-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.factory'))
  await writeFile(join(home, '.factory', 'settings.json'), '{"model":"account"}')
  const input = { agent: 'droid', workspacePath: home, accountHomePath: home }
  expect(await workspaceMayOverrideDefaultModel(input)).toBe(false)
  await writeFile(join(home, '.factory', 'settings.local.json'), '{"model":"project"}')
  expect(await workspaceMayOverrideDefaultModel(input)).toBe(true)
})

it('does not promote a Droid project default after its settings disappear', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-droid-launch-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'repo')
  const settings = join(cwd, '.factory', 'settings.local.json')
  await mkdir(join(cwd, '.factory'), { recursive: true })
  await writeFile(settings, '{"model":"project"}')
  const launch = {
    cwd,
    accountHome: { variable: 'FACTORY_HOME_OVERRIDE', path: home },
    spec: { agent: 'droid', dialect: DROID_ACP_DIALECT }
  } as const
  const options = await acpOptionsForLaunch(launch)
  const availableModels = ['account', 'project'].map((modelId) => ({ modelId, name: modelId }))
  options.adoptSession({ models: { currentModelId: 'project', availableModels } }, 'new')
  await rm(settings)
  expect(options.read().models.map((row) => row.id)).toEqual(['account', 'project'])
  expect(options.configuredDefault()).toBeUndefined()

  const next = await acpOptionsForLaunch(launch)
  next.adoptSession({ models: { currentModelId: 'account', availableModels } }, 'new')
  expect(next.configuredDefault()?.modelId).toBe('account')
})

it('remembers the Droid account default across restarts without adopting project choices', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-droid-default-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  const folder = join(repo, 'app')
  await mkdir(join(repo, '.factory'), { recursive: true })
  await mkdir(folder)
  await writeFile(join(repo, '.git'), 'gitdir: ../worktrees/repo')
  await writeFile(join(repo, '.factory', 'settings.json'), '{"hooks":{}}')
  const record = agentSessionRecordFixture({
    sessionId: 'droid-chat',
    provider: 'droid',
    accountHome: { variable: 'FACTORY_HOME_OVERRIDE', path: home },
    location: { workspaceKind: 'folder' }
  })
  const fingerprint = agentModelCatalogFingerprintForRecord(record)
  const persistence = createAgentModelCatalogFilePersistence(home)
  onTestFinished(() => persistence.close())
  const store = new AgentModelCatalogStore()
  await store.attachPersistence(persistence)
  const deps = {
    store,
    getRecord: () => record,
    recordWorkspacePath: async () => folder,
    workspaceMayOverrideDefaultModel
  }
  const models = ['account', 'project'].map((id) => ({
    id,
    label: id,
    isDefault: false,
    efforts: [{ value: 'medium', label: 'Medium' }]
  }))
  const report = async (modelId: string) => {
    const saved = store.recordSuccess(
      fingerprint,
      'droid',
      { origin: 'live-session', models },
      'live'
    )
    await recordConfiguredDefault(
      deps,
      record,
      fingerprint,
      { modelId, effort: 'medium' },
      () => true,
      saved?.live
    )
  }
  await report('account')
  await writeFile(
    join(repo, '.factory', 'settings.local.json'),
    '{"sessionDefaultSettings":{"model":"project"}}'
  )
  await report('project')
  await store.flushPersistence()

  const [saved] = await persistence.load()
  expect(saved.configured).toMatchObject({ modelId: 'account', effort: 'medium' })
  expect(saved.models.filter((row) => row.isDefault).map((row) => row.id)).toEqual(['account'])
})
