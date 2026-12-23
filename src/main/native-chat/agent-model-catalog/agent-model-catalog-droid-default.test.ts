import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import { recordConfiguredDefault } from './agent-model-catalog-workspace'
import { workspaceMayOverrideDefaultModel } from './agent-project-model-override'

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
