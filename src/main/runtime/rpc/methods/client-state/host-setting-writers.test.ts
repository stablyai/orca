import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/cli-agent-caller-capability'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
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
import { DESKTOP_RPC_CALLER } from '../../callers/rpc-caller-identity'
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
  codexTerminalServerIsolation: true,
  terminalScopeHistoryByWorktree: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: 4,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false,
  customAcpAgents: undefined,
  customCliAgents: undefined,
  agentPermissionProjects: {},
  agentPermissionFolders: {}
}
const after = {
  codexTerminalServerIsolation: false,
  terminalScopeHistoryByWorktree: false,
  artifactSharingEnabled: true,
  agentSkillSharingEnabled: true,
  nestedWorkerMaxDepth: 9,
  orchestrationWorkerAutoReleaseEnabled: false,
  orchestrationCoordinatorApprovalsEnabled: true,
  customAcpAgents: [
    {
      id: 'my-acp',
      name: 'My ACP',
      command: 'my-acp',
      args: ['--acp'],
      env: { API_TOKEN: 'secret-acp' }
    }
  ],
  customCliAgents: [
    {
      id: 'my-cli',
      name: 'My CLI',
      command: 'my-cli',
      args: [],
      env: { CLI_TOKEN: 'secret-cli' }
    }
  ],
  agentPermissionProjects: { 'proj-1': { default: 'full-access' } },
  agentPermissionFolders: { '/srv/guarded': { overrides: { claude: 'full-access' } } }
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
  runtime.parts.commands.artifacts.setService(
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

  const read = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'settings-read', authToken: 'test', method: 'settings.get', params: null },
      options
    )
  const phoneReply = await read(refused['a phone'])
  expect(phoneReply).toMatchObject({
    ok: true,
    result: {
      settings: {
        customAcpAgents: [{ id: 'my-acp', name: 'My ACP' }],
        customCliAgents: [{ id: 'my-cli', name: 'My CLI' }]
      }
    }
  })
  expect(JSON.stringify(phoneReply)).not.toContain('secret-acp')
  expect(JSON.stringify(phoneReply)).not.toContain('secret-cli')
  const desktopReply = await read(desktopPerson)
  expect(desktopReply).toMatchObject({
    ok: true,
    result: {
      settings: {
        customAcpAgents: [{ id: 'my-acp', env: { API_TOKEN: 'secret-acp' } }],
        customCliAgents: [{ id: 'my-cli', env: { CLI_TOKEN: 'secret-cli' } }]
      }
    }
  })
})

it.each([
  { pausedAccounts: { claude: ['c1'] } },
  { automaticAccountSwitchingByProvider: { claude: false } }
])('blocks mobile, plugin, and agent writes to %o while allowing desktop', async (patch) => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  const update = (options: RpcDispatchStreamingOptions) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      {
        id: 'settings',
        authToken: 'test',
        method: 'settings.update',
        params: patch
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
  expect(runtime.parts.host.getClientSettings().pausedAccounts).toEqual({})

  await expect(
    update({ callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person })
  ).resolves.toMatchObject({
    ok: true,
    result: { settings: patch }
  })
  expect(store.getSettings()).toMatchObject(patch)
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
  expect(runtime.parts.host.getClientSettings()).toMatchObject({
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

it('gates scoped settings.mutateAgentLaunch mutations to local desktop or paired desktop person callers', async () => {
  const dataFile = join(directory, 'launch-state.json')
  const store = createSqliteTestStore(Store, { dataFile })
  store.updateSettings({
    agentPermissionProjects: { 'proj-keep': { default: 'ask' } },
    agentPermissionFolders: { '/srv/keep': { default: 'ask' } }
  })
  const runtime = new OrcaRuntimeService(store)
  const mutate = (options: RpcDispatchStreamingOptions, params: unknown) =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'mutate-launch', authToken: 'test', method: 'settings.mutateAgentLaunch', params },
      options
    )
  const desktopPerson: RpcDispatchStreamingOptions = {
    callerScope: paired,
    pairedDeviceId: 'desktop-1',
    clientCapabilities: person
  }
  const localDesktop: RpcDispatchStreamingOptions = {
    caller: DESKTOP_RPC_CALLER
  }
  const blockedCallers: Record<string, RpcDispatchStreamingOptions> = {
    ...refused,
    'a plugin on a paired desktop': {
      ...desktopPerson,
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    },
    'a plugin on local desktop': {
      ...localDesktop,
      plugin: { key: 'test-plugin', name: 'Test Plugin' }
    }
  }
  const scopedMutations = [
    { type: 'project-permission', projectId: 'proj-new', choice: 'full-access' },
    { type: 'project-permission-remove', projectId: 'proj-keep' },
    { type: 'folder-permission', folderPath: '/srv/guarded', choice: 'full-access' },
    { type: 'folder-permission-remove', folderPath: '/srv/keep' }
  ] as const

  for (const [who, options] of Object.entries(blockedCallers)) {
    for (const mutation of scopedMutations) {
      await expect(
        mutate(options, mutation),
        `${who} mutating ${mutation.type}`
      ).resolves.toMatchObject({ ok: false })
    }
  }
  expect(store.getSettings().agentPermissionProjects).toEqual({ 'proj-keep': { default: 'ask' } })
  expect(store.getSettings().agentPermissionFolders).toEqual({ '/srv/keep': { default: 'ask' } })

  // Non-scoped launch mutations stay unchanged for non-desktop callers with settings-write.
  await expect(
    mutate(refused["this host's own orca CLI"], { type: 'default', agent: 'codex' })
  ).resolves.toMatchObject({ ok: true })
  expect(store.getSettings().defaultTuiAgent).toBe('codex')

  // Local desktop window (no callerScope) and paired desktop person are both allowed.
  await expect(
    mutate(localDesktop, { type: 'project-permission', projectId: 'proj-local', choice: 'ask' })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    mutate(localDesktop, { type: 'folder-permission', folderPath: '/srv/local', choice: 'ask' })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    mutate(desktopPerson, {
      type: 'project-permission-remove',
      projectId: 'proj-local'
    })
  ).resolves.toMatchObject({ ok: true })
  await expect(
    mutate(desktopPerson, {
      type: 'folder-permission-remove',
      folderPath: '/srv/local'
    })
  ).resolves.toMatchObject({ ok: true })
  expect(store.getSettings().agentPermissionProjects).toEqual({ 'proj-keep': { default: 'ask' } })
  expect(store.getSettings().agentPermissionFolders).toEqual({ '/srv/keep': { default: 'ask' } })
})
