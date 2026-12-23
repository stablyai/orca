import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDroidConfiguredDefault } from './droid-settings-default-model'
import { workspaceMayOverrideDefaultModel } from '../native-chat/agent-model-catalog/agent-project-model-override'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createAgentModelCatalogService } from '../native-chat/agent-model-catalog/agent-model-catalog-service'
import { agentModelCatalogFingerprint } from '../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'

const DROID_MODELS: AgentSessionModelOption[] = [
  {
    id: 'claude-sonnet-5-6',
    label: 'Claude Sonnet 5.6',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ]
  },
  {
    id: 'claude-opus-5-6',
    label: 'Claude Opus 5.6',
    isDefault: false,
    efforts: [
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ]
  }
]

describe('Droid configured defaults and project overrides', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-droid-defaults-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('reads model and normalized reasoningEffort from ~/.factory/settings.json and settings.local.json', async () => {
    const factoryDir = join(root, '.factory')
    await mkdir(factoryDir, { recursive: true })
    await writeFile(
      join(factoryDir, 'settings.json'),
      JSON.stringify({ model: '  claude-sonnet-5-6  ', reasoningEffort: 'Medium' }),
      'utf8'
    )

    expect(await readDroidConfiguredDefault(root)).toEqual({
      modelId: 'claude-sonnet-5-6',
      effort: 'medium'
    })

    await writeFile(
      join(factoryDir, 'settings.local.json'),
      JSON.stringify({ model: 'claude-opus-5-6', reasoningEffort: 'high' }),
      'utf8'
    )

    expect(await readDroidConfiguredDefault(root)).toEqual({
      modelId: 'claude-opus-5-6',
      effort: 'high'
    })
  })

  it('supports sessionDefaultSettings fallback and ignores missing, malformed, or invalid values', async () => {
    expect(await readDroidConfiguredDefault(root)).toBeUndefined()

    const factoryDir = join(root, '.factory')
    await mkdir(factoryDir, { recursive: true })

    await writeFile(join(factoryDir, 'settings.json'), '{not-valid-json', 'utf8')
    expect(await readDroidConfiguredDefault(root)).toBeUndefined()

    await writeFile(join(factoryDir, 'settings.json'), JSON.stringify(['not-an-object']), 'utf8')
    expect(await readDroidConfiguredDefault(root)).toBeUndefined()

    await writeFile(
      join(factoryDir, 'settings.json'),
      JSON.stringify({ model: '   ', reasoningEffort: 42 }),
      'utf8'
    )
    expect(await readDroidConfiguredDefault(root)).toBeUndefined()

    await writeFile(
      join(factoryDir, 'settings.json'),
      JSON.stringify({
        sessionDefaultSettings: { model: 'claude-sonnet-5-6', reasoningEffort: 'unknown-tier' }
      }),
      'utf8'
    )
    expect(await readDroidConfiguredDefault(root)).toEqual({
      modelId: 'claude-sonnet-5-6'
    })
  })

  it('treats project .factory settings with model keys as overrides while keeping clean workspaces and account home defaults', async () => {
    const homeDir = join(root, 'home')
    const projectDir = join(root, 'project')
    await mkdir(join(homeDir, '.factory'), { recursive: true })
    await mkdir(join(projectDir, '.git'), { recursive: true })
    await writeFile(join(projectDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(
      join(homeDir, '.factory', 'settings.json'),
      JSON.stringify({ model: 'claude-sonnet-5-6', reasoningEffort: 'medium' }),
      'utf8'
    )

    expect(
      await workspaceMayOverrideDefaultModel({
        agent: 'droid',
        workspacePath: projectDir,
        accountHomePath: homeDir
      })
    ).toBe(false)

    // Account home's own ~/.factory/settings.json is not a project override.
    expect(
      await workspaceMayOverrideDefaultModel({
        agent: 'droid',
        workspacePath: homeDir,
        accountHomePath: homeDir
      })
    ).toBe(false)

    // Non-model project settings (hooks) do not invalidate the account default.
    await mkdir(join(projectDir, '.factory'), { recursive: true })
    await writeFile(
      join(projectDir, '.factory', 'settings.json'),
      JSON.stringify({ hooks: {} }),
      'utf8'
    )
    expect(
      await workspaceMayOverrideDefaultModel({
        agent: 'droid',
        workspacePath: projectDir,
        accountHomePath: homeDir
      })
    ).toBe(false)

    // Project model override invalidates the account default for that workspace.
    await writeFile(
      join(projectDir, '.factory', 'settings.local.json'),
      JSON.stringify({ model: 'claude-opus-5-6' }),
      'utf8'
    )
    expect(
      await workspaceMayOverrideDefaultModel({
        agent: 'droid',
        workspacePath: projectDir,
        accountHomePath: homeDir
      })
    ).toBe(true)
  })

  it('seeds cached Droid catalogs from ~/.factory/settings.json and records live session defaults without workspace overrides', async () => {
    const homeDir = join(root, 'home')
    const workspaceDir = join(root, 'repo')
    await mkdir(join(homeDir, '.factory'), { recursive: true })
    await mkdir(join(workspaceDir, '.git'), { recursive: true })
    await writeFile(join(workspaceDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
    await writeFile(
      join(homeDir, '.factory', 'settings.json'),
      JSON.stringify({ model: 'claude-sonnet-5-6', reasoningEffort: 'medium' }),
      'utf8'
    )

    const accountHome = { variable: 'FACTORY_HOME_OVERRIDE', path: homeDir }
    const store = new AgentModelCatalogStore()
    const fingerprint = agentModelCatalogFingerprint({
      agent: 'droid',
      accountHome,
      wslDistro: null
    })
    // Simulate an existing cached Droid catalog with configured: null and isDefault: false.
    store.recordSuccess(
      fingerprint,
      'droid',
      { models: DROID_MODELS, origin: 'live-session' },
      'live'
    )

    const record = agentSessionRecordFixture({
      sessionId: 'sess-droid-1',
      provider: 'droid',
      accountHome,
      location: { workspaceId: 'ws-1', workspaceKind: 'git-worktree' }
    })

    const service = createAgentModelCatalogService({
      store,
      getConversation: () => undefined,
      getRecord: (id) => (id === record.sessionId ? record : undefined),
      drivesRecord: () => true,
      resolveAccountHome: async () => accountHome,
      recordWorkspacePath: async () => workspaceDir,
      workspaceMayOverrideDefaultModel,
      readAccountConfiguredDefault: async ({ agent, accountHomePath }) =>
        agent === 'droid' ? readDroidConfiguredDefault(accountHomePath) : undefined
    })

    try {
      const read = await service.read({
        agent: 'droid',
        workspacePath: workspaceDir,
        waitForListing: true
      })
      expect(read.origin).toBe('live-session')
      if (read.origin !== 'unknown') {
        expect(read.listingNamesConfiguredModel).toBe(true)
        const sonnet = read.models.find((model) => model.id === 'claude-sonnet-5-6')
        const opus = read.models.find((model) => model.id === 'claude-opus-5-6')
        expect(sonnet?.isDefault).toBe(true)
        expect(sonnet?.defaultEffort).toBe('medium')
        expect(sonnet?.declaredDefaultEffort).toBe('medium')
        expect(opus?.isDefault).toBe(false)
      }

      // Live session default recording updates configured default in non-overriding workspace.
      service.recordLiveListing(record.sessionId, {
        models: DROID_MODELS,
        configuredDefault: { modelId: 'claude-opus-5-6', effort: 'high' }
      })
      await vi.waitFor(() => {
        expect(store.get(fingerprint)?.configured?.modelId).toBe('claude-opus-5-6')
      })
      expect(store.get(fingerprint)?.configured?.effort).toBe('high')
    } finally {
      await service.stop()
    }
  })
})
