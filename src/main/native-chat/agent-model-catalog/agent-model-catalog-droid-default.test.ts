import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, expect, it, onTestFinished } from 'vitest'
import { agentSessionRecordFixture } from '../testing/agent-session-record-test-fixture'
import { agentModelCatalogFingerprintForRecord } from './agent-model-catalog-fingerprint'
import { AgentModelCatalogInternPool } from './agent-model-catalog-intern'
import {
  decodeCatalogRowJson,
  encodeCatalogRow,
  parseCatalogEntry
} from './agent-model-catalog-row-codec'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import { recordConfiguredDefault } from './agent-model-catalog-workspace'
import { workspaceMayOverrideDefaultModel } from './agent-project-model-override'

it('recognizes account settings when a Droid chat starts in the account home', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-droid-home-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const home = join(root, 'account')
  const alias = join(root, 'alias')
  await mkdir(join(home, '.factory'), { recursive: true })
  await symlink(home, alias, 'junction')
  await writeFile(join(home, '.factory', 'settings.json'), '{"model":"account"}')
  const input = { agent: 'droid', workspacePath: home, accountHomePath: home }
  const viaAlias = { ...input, workspacePath: alias }
  expect(await workspaceMayOverrideDefaultModel(input)).toBe(false)
  expect(await workspaceMayOverrideDefaultModel(viaAlias)).toBe(false)
  await writeFile(join(home, '.factory', 'settings.local.json'), '{"model":"project"}')
  expect(await workspaceMayOverrideDefaultModel(input)).toBe(true)
  expect(await workspaceMayOverrideDefaultModel(viaAlias)).toBe(true)
})

it('restores the Droid account default from a saved catalog without adopting project choices', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-droid-default-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const repo = join(home, 'repo')
  const folder = join(repo, 'app')
  const settings = join(home, '.factory', 'settings.json')
  await mkdir(join(home, '.factory'))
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
  const store = new AgentModelCatalogStore()
  const restore = async () => {
    const entry = store.get(fingerprint)
    assert(entry)
    const { json } = await encodeCatalogRow(entry)
    const restored = parseCatalogEntry(
      JSON.parse(await decodeCatalogRowJson(json)),
      new AgentModelCatalogInternPool()
    )
    assert(restored)
    return restored
  }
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
  const report = async (modelId: string | null, effort = 'medium') => {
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
      modelId === null ? null : { modelId, effort },
      () => true,
      saved?.live
    )
  }
  const account = '{"model":"account","reasoningEffort":"medium"}'
  await writeFile(settings, account)
  const local = join(repo, '.factory', 'settings.local.json')
  await writeFile(local, '{"sessionDefaultSettings":{"model":"project"}}')
  await report('account')
  expect(store.get(fingerprint)?.configured).toBeNull()
  await rm(local)
  await report('account')
  expect(store.get(fingerprint)?.configured?.modelId).toBe('account')
  // The project file that supplied the report is already gone when the catalog checks.
  await report('project')
  expect(store.get(fingerprint)?.configured?.modelId).toBe('account')
  await report('account', 'high')
  await writeFile(local, '{"model":"project"}')
  await report(null)
  await rm(local)
  await writeFile(settings, '{')
  await report('project')
  await rm(settings)
  await report('project')
  const saved = await restore()
  expect(saved.configured).toMatchObject({ modelId: 'account', effort: 'medium' })
  expect(saved.models.filter((row) => row.isDefault).map((row) => row.id)).toEqual(['account'])

  // A chat's missing model cannot retire a default still declared by the account.
  await writeFile(settings, account)
  await report(null)
  expect(store.get(fingerprint)?.configured).toMatchObject({ modelId: 'account', effort: 'medium' })
  await writeFile(settings, '{"sessionDefaultSettings":{"reasoningEffort":false}}')
  await report('project')
  expect(store.get(fingerprint)?.configured?.modelId).toBe('account')
  await writeFile(settings, '{}')
  await report('project')
  expect(store.get(fingerprint)?.configured).toBeNull()
  await writeFile(settings, account)
  await report('account')
  expect(store.get(fingerprint)?.configured?.modelId).toBe('account')
  await writeFile(settings, '{"sessionDefaultSettings":{"reasoningEffort":"medium"}}')
  await report(null)
  const cleared = await restore()
  expect(cleared.configured).toBeNull()
  expect(cleared.models.map((row) => [row.id, row.isDefault])).toEqual([
    ['account', false],
    ['project', false]
  ])
})
