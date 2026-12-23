import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import { createAgentModelCatalogFilePersistence } from './agent-model-catalog-persistence'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import { recordConfiguredDefault } from './agent-model-catalog-workspace'
import { workspaceMayOverrideDefaultModel } from './agent-project-model-override'

it('does not persist a DSH workspace default after its launch .env disappears', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-dsh-default-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const workspacePath = join(home, 'project')
  await mkdir(workspacePath)
  const envPath = join(workspacePath, '.env')
  await writeFile(envPath, 'MODEL=project-model\nEFFORT=low\n')
  const record = agentSessionRecordFixture({
    sessionId: 'dsh-env-session',
    provider: 'dsh',
    accountHome: { variable: 'DSH_HOME', path: join(home, '.dsh') },
    location: { workspaceKind: 'folder' }
  })
  const fingerprint = agentModelCatalogFingerprintForRecord(record)
  const persistence = createAgentModelCatalogFilePersistence(home)
  onTestFinished(() => persistence.close())
  const store = new AgentModelCatalogStore()
  await store.attachPersistence(persistence)
  const models = ['account-model', 'project-model'].map((id) => ({
    id,
    label: id,
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ]
  }))
  store.recordSuccess(
    fingerprint,
    'dsh',
    { origin: 'probe', models, configured: { model: 'account-model', effort: 'high' } },
    'discovery'
  )
  await rm(envPath)
  const live = store.recordSuccess(fingerprint, 'dsh', { origin: 'live-session', models }, 'live')
  await recordConfiguredDefault(
    {
      store,
      getRecord: () => record,
      recordWorkspacePath: async () => workspacePath,
      workspaceMayOverrideDefaultModel
    },
    record,
    fingerprint,
    { modelId: 'project-model', effort: 'low' },
    () => true,
    live?.live
  )
  await store.flushPersistence()
  const reloaded = new AgentModelCatalogStore()
  await reloaded.attachPersistence(persistence)
  expect(reloaded.get(fingerprint)?.configured).toMatchObject({
    modelId: 'account-model',
    effort: 'high'
  })
})
