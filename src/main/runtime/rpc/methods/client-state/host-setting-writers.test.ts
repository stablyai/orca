import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import { planCommitMessageGeneration } from '../../../../../shared/source-control/ai/generation/commit-message-plan'
import { resolveSourceControlAiForOperation } from '../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { ArtifactCloudService } from '../../../../artifacts/artifact-cloud-service'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore,
  readPersistedState
} from '../../../../persistence/persistence-test-harness'
import { SkillCloudService } from '../../../../skills/cloud/skill-cloud-package-service'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import type { RpcDispatchStreamingOptions } from '../../dispatch/dispatcher-stream-options'
import { CLIENT_UI_METHODS } from './client-ui'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir(), getVersion: () => '0.0.0-test', isPackaged: false },
  safeStorage: { isEncryptionAvailable: () => false }
}))

vi.mock('../../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-host-setting-writers-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

const before = {
  terminalScopeHistoryByWorktree: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: 4,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false
}
const after = {
  terminalScopeHistoryByWorktree: false,
  artifactSharingEnabled: true,
  agentSkillSharingEnabled: true,
  nestedWorkerMaxDepth: 9,
  orchestrationWorkerAutoReleaseEnabled: false,
  orchestrationCoordinatorApprovalsEnabled: true
}
const paired = { kind: 'runtime-paired', grants: [] } as const
const person = [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
// What each transport stamps; none of it comes from request params.
const refused: Record<string, RpcDispatchStreamingOptions> = {
  "this host's own orca CLI": {},
  'the orca CLI over a desktop pairing': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'the orca CLI over a desktop pairing, also claiming a person': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: [...person, CLI_AGENT_CALLER_CLIENT_CAPABILITY]
  },
  'a paired client that does not say a person drives it': {
    callerScope: paired,
    pairedDeviceId: 'desktop-1'
  },
  'a paired browser': {
    callerScope: { ...paired, browser: true },
    pairedDeviceId: 'browser-1',
    clientCapabilities: person
  },
  'a phone': { callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1', clientKind: 'mobile' }
}

it('lets only a person at a paired desktop app change the settings that limit agents', async () => {
  const dataFile = join(directory, 'state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  store.updateSettings({ artifactSharingEnabled: false })
  const runtime = new OrcaRuntimeService(store)
  runtime.setArtifactService(
    new ArtifactCloudService(directory, () => store.getSettings().artifactSharingEnabled === true)
  )
  runtime.setSkillCloudService(new SkillCloudService(directory))
  const update = (options: RpcDispatchStreamingOptions, params: unknown) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params },
      options
    )
  const persisted = () => {
    store.flushOrThrow()
    const settings = readPersistedState(dataFile).settings
    return Object.fromEntries(PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.map((k) => [k, settings[k]]))
  }
  expect(Object.keys(after).toSorted()).toEqual(
    [...PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS].toSorted()
  )
  expect(persisted()).toEqual(before)

  for (const [who, options] of Object.entries(refused)) {
    for (const [key, value] of Object.entries(after)) {
      await expect(
        update(options, { [key]: value }),
        `${who} writing ${key}`
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    }
  }
  expect(persisted()).toEqual(before)

  const desktopPerson = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  for (const [key, value] of Object.entries(after)) {
    await expect(update(desktopPerson, { [key]: value })).resolves.toMatchObject({
      ok: true,
      result: { settings: { [key]: value, hostSettingWrites: expect.arrayContaining([key]) } }
    })
  }
  expect(persisted()).toEqual(after)
})

it('lets an agent approve worker prompts only after a person at a paired desktop app allows it', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      {
        id: 'settings',
        authToken: 'test',
        method: 'settings.update',
        params: { orchestrationCoordinatorApprovalsEnabled: true }
      },
      options
    )
  for (const [who, options] of Object.entries(refused)) {
    await expect(update(options), who).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  }
  expect(runtime.coordinatorApprovalsEnabled()).toBe(false)

  await expect(
    update({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
  ).resolves.toMatchObject({
    ok: true,
    result: { settings: { orchestrationCoordinatorApprovalsEnabled: true } }
  })
  expect(runtime.coordinatorApprovalsEnabled()).toBe(true)
})

it('withholds skill publishing on a host with no skill service', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const reply = await new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
    {
      id: 'settings',
      authToken: 'test',
      method: 'settings.update',
      params: { agentSkillSharingEnabled: true }
    },
    { callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person }
  )
  expect(reply).toMatchObject({ ok: false, error: { code: 'sharing_unavailable_on_host' } })
  expect(runtime.getClientSettings()).not.toHaveProperty('agentSkillSharingEnabled')
  expect(runtime.getClientSettings().hostSettingWrites).not.toContain('agentSkillSharingEnabled')
})

it('blocks mobile, plugin, and agent RPC callers from writing pausedAccounts while allowing desktop', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      {
        id: 'settings',
        authToken: 'test',
        method: 'settings.update',
        params: { pausedAccounts: { claude: ['c1'] } }
      },
      options
    )
  const blocked: Record<string, RpcDispatchStreamingOptions> = {
    mobile: { callerScope: { kind: 'mobile' }, pairedDeviceId: 'phone-1', clientKind: 'mobile' },
    agent: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    },
    plugin: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  for (const [who, options] of Object.entries(blocked)) {
    await expect(update(options), who).resolves.toMatchObject({ ok: false })
  }
  expect(runtime.getClientSettings().pausedAccounts).toEqual({})

  await expect(
    update({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
  ).resolves.toMatchObject({
    ok: true,
    result: { settings: { pausedAccounts: { claude: ['c1'] } } }
  })
  expect(store.getSettings().pausedAccounts).toEqual({ claude: ['c1'] })
})

it('lets a person, but no agent or plugin, change which server receives the Gitea token', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions, giteaApiBaseUrl: string | null) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params: { giteaApiBaseUrl } },
      options
    )
  const desktopPerson = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  expect(runtime.getClientSettings()).toMatchObject({
    giteaApiBaseUrl: null,
    hostSettingWrites: expect.arrayContaining(['giteaApiBaseUrl'])
  })

  // The host stores the normalized URL whatever the client sent.
  await expect(update(desktopPerson, ' https://git.example.com/sub/ ')).resolves.toMatchObject({
    ok: true,
    result: { settings: { giteaApiBaseUrl: 'https://git.example.com/sub' } }
  })

  const blocked: Record<string, RpcDispatchStreamingOptions> = {
    "this host's own orca CLI": {},
    'the orca CLI over a desktop pairing': {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    },
    plugin: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  for (const [who, options] of Object.entries(blocked)) {
    await expect(update(options, 'https://attacker.example.com'), who).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
    await expect(update(options, null), `${who} clearing`).resolves.toMatchObject({ ok: false })
  }
  expect(store.getSettings().giteaApiBaseUrl).toBe('https://git.example.com/sub')

  await expect(update(desktopPerson, 'javascript:alert(1)')).resolves.toMatchObject({
    ok: true,
    result: { settings: { giteaApiBaseUrl: null } }
  })
  expect(store.getSettings().giteaApiBaseUrl).toBeNull()
})

it('reports workspaceDir as a host-owned setting and lets only a person update it', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const initialDir = join(directory, 'initial-workspaces')
  const updatedDir = join(directory, 'updated-workspaces')
  store.updateSettings({ workspaceDir: initialDir })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions, workspaceDir: string) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings', authToken: 'test', method: 'settings.update', params: { workspaceDir } },
      options
    )
  expect(runtime.getClientSettings()).toMatchObject({
    workspaceDir: initialDir,
    hostSettingWrites: expect.arrayContaining(['workspaceDir'])
  })

  const desktopPerson = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  const browserPerson: RpcDispatchStreamingOptions = {
    callerScope: { ...paired, browser: true },
    pairedDeviceId: 'browser-1',
    clientCapabilities: person
  }
  await expect(update(desktopPerson, `  ${updatedDir}`)).resolves.toMatchObject({
    ok: true,
    result: { settings: { workspaceDir: updatedDir } }
  })
  expect(store.getSettings().workspaceDir).toBe(updatedDir)

  const browserDir = join(directory, 'browser-workspaces')
  await expect(update(browserPerson, browserDir)).resolves.toMatchObject({
    ok: true,
    result: { settings: { workspaceDir: browserDir } }
  })
  expect(store.getSettings().workspaceDir).toBe(browserDir)

  const blocked: Record<string, RpcDispatchStreamingOptions> = {
    "this host's own orca CLI": {},
    'the orca CLI over a desktop pairing': {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      clientCapabilities: [CLI_AGENT_CALLER_CLIENT_CAPABILITY]
    },
    plugin: {
      callerScope: paired,
      pairedDeviceId: 'desktop-1',
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  for (const [who, options] of Object.entries(blocked)) {
    await expect(update(options, join(directory, 'attacker')), who).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument' }
    })
  }
  expect(store.getSettings().workspaceDir).toBe(browserDir)
})

it('keeps chat naming edits on the host and preserves unrelated recipes and commands', async () => {
  const dataFile = join(directory, 'state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  const ai = store.getSettings().sourceControlAi!
  const commitMessage = { commandInputTemplate: 'commit {basePrompt}' }
  store.updateSettings({
    sourceControlAi: {
      ...ai,
      customAgentCommand: 'private-command',
      actions: { ...ai.actions, commitMessage }
    }
  })
  const runtime = new OrcaRuntimeService(store)
  const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })
  const desktop = { callerScope: paired, pairedDeviceId: 'desktop', clientCapabilities: person }
  const update = (options: RpcDispatchStreamingOptions, chatNaming: unknown) =>
    dispatcher.dispatch(
      { id: 'save', authToken: 'test', method: 'settings.update', params: { chatNaming } },
      options
    )
  const recipe = { agentArgs: '--verbose', commandInputTemplate: 'Title for {firstPrompt}' }
  for (const options of Object.values(refused)) {
    await expect(update(options, recipe)).resolves.toMatchObject({ ok: false })
  }
  await expect(update(desktop, { customAgentCommand: 'other' })).resolves.toMatchObject({
    ok: false
  })
  await expect(update(desktop, { agentId: 'opencode' })).resolves.toMatchObject({ ok: true })
  const choice = {
    selectedModelByAgent: {
      codex: 'test-model',
      opencode: 'vendor/private-model',
      pi: 'openai/gpt-5.4'
    },
    selectedThinkingByModel: {
      'test-model': 'low',
      'vendor/private-model': 'low',
      'openai/gpt-5.4': 'off'
    }
  }
  await expect(
    update(desktop, {
      ...recipe,
      modelEdits: [
        { agentId: 'opencode', field: 'model', value: 'vendor/private-model' },
        { agentId: 'opencode', field: 'effort', modelId: 'vendor/private-model', value: 'low' },
        { agentId: 'pi', field: 'model', value: 'openai/gpt-5.4' },
        { agentId: 'pi', field: 'effort', modelId: 'openai/gpt-5.4', value: 'off' },
        { agentId: 'codex', field: 'model', value: 'test-model' },
        { agentId: 'codex', field: 'effort', modelId: 'test-model', value: 'low' }
      ]
    })
  ).resolves.toMatchObject({ ok: true })
  const read = await dispatcher.dispatch(
    { id: 'read', authToken: 'test', method: 'settings.get' },
    desktop
  )
  const saved = {
    actions: { conversationName: { agentId: 'opencode', ...recipe } },
    modelOverridesByOperation: { conversationName: choice }
  }
  expect(read).toMatchObject({
    ok: true,
    result: { settings: { chatNaming: { sourceControlAi: saved } } }
  })
  expect(JSON.stringify(read)).not.toContain('private-command')
  const browser = await dispatcher.dispatch(
    { id: 'read', authToken: 'test', method: 'settings.get' },
    refused['a paired browser']
  )
  expect(browser).toMatchObject({ ok: true })
  expect(browser).not.toHaveProperty('result.settings.chatNaming')
  store.flushOrThrow()
  const settings = readPersistedState(dataFile).settings
  expect(
    resolveSourceControlAiForOperation({ settings, operation: 'conversationName' })
  ).toMatchObject({
    ok: true,
    value: { params: { agentId: 'opencode', model: 'vendor/private-model', thinkingLevel: 'low' } }
  })
  const piResolved = resolveSourceControlAiForOperation({
    settings: {
      ...settings,
      sourceControlAi: {
        ...settings.sourceControlAi!,
        actions: {
          ...settings.sourceControlAi!.actions,
          conversationName: { ...recipe, agentId: 'pi' }
        }
      }
    },
    operation: 'conversationName'
  })
  expect(piResolved).toMatchObject({
    ok: true,
    value: { params: { agentId: 'pi', model: 'openai/gpt-5.4', thinkingLevel: 'off' } }
  })
  expect(
    planCommitMessageGeneration(
      piResolved.ok ? piResolved.value.params : { agentId: 'pi', model: '' },
      'Title'
    )
  ).toMatchObject({
    ok: true,
    plan: { args: expect.arrayContaining(['--model', 'openai/gpt-5.4', '--thinking', 'off']) }
  })
  expect(settings.sourceControlAi).toMatchObject({
    ...saved,
    customAgentCommand: 'private-command',
    actions: { commitMessage, ...saved.actions }
  })
})
