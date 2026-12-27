import { workerPermissionForLaunch } from '../orchestration/worker/start/worker-chat-permission'
import { agentEnvironmentPatch } from '#shared/agent-launch/choices/agent-launch-environment-updates'
import { ProfileStateSqliteAuthority } from '../../../../persistence/profile-state/profile-state-sqlite-authority'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { CLI_AGENT_CALLER_CLIENT_CAPABILITY } from '#shared/remote-runtime/cli-agent-caller-capability'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '#shared/settings/host-owned-settings'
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
  agentWorkerHonorAgentPermission: {},
  codexTerminalServerIsolation: true,
  terminalScopeHistoryByWorktree: true,
  artifactSharingEnabled: false,
  agentSkillSharingEnabled: false,
  nestedWorkerMaxDepth: 4,
  orchestrationWorkerAutoReleaseEnabled: true,
  orchestrationCoordinatorApprovalsEnabled: false
}
const after = {
  agentWorkerHonorAgentPermission: { codex: true },
  codexTerminalServerIsolation: false,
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

it('protects opted-in rows in typed and legacy edits, including mixed hook writes', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  store.updateSettings({ agentPermissionDefault: 'auto', agentPermissionOverrides: {} })
  const runtime = new OrcaRuntimeService(store)
  const desktop = { callerScope: paired, pairedDeviceId: 'desktop-1', clientCapabilities: person }
  const browser = refused['a paired browser']
  const rpc = (params: unknown, options = browser, method = 'settings.update') =>
    new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS }).dispatch(
      { id: 'save', authToken: 'test', method, params },
      options
    )
  const mutate = (params: unknown, options = browser) =>
    rpc(params, options, 'settings.mutateAgentLaunch')
  const deny = { ok: false, error: { code: 'invalid_argument' } }
  for (const delta of [{ unknownAgent: true }, { goose: 'true' }]) {
    expect(await rpc({ agentWorkerHonorAgentPermission: delta }, desktop)).toMatchObject(deny)
  }
  const row = { type: 'permission', agent: 'goose', choice: 'full-access' }
  expect(await mutate(row)).toMatchObject({ ok: true })
  for (const delta of [{ goose: true }, { codex: true }, {}]) {
    expect(await rpc({ agentWorkerHonorAgentPermission: delta }, desktop)).toMatchObject({
      ok: true
    })
  }
  expect(store.getSettings().agentWorkerHonorAgentPermission).toEqual({ goose: true, codex: true })
  const unrelated = await rpc({ machineName: 'fixture' }, desktop)
  expect(unrelated).toMatchObject({ ok: true })
  expect(unrelated).not.toHaveProperty('result.settings.agentWorkerHonorAgentPermission')
  const ask = { ...row, choice: 'ask' }
  expect(await mutate(ask)).toMatchObject(deny)
  for (const patch of [
    { agentDefaultArgs: { codex: '--dangerously-bypass-approvals-and-sandbox' } },
    { agentDefaultEnv: {} },
    { agentDefaultEnv: {}, agentStatusHooksEnabled: false },
    { nativeChatPermissionMode: 'ask' }
  ]) {
    expect(await rpc(patch)).toMatchObject(deny)
  }
  expect(await rpc({ agentDefaultEnv: {} }, desktop)).toMatchObject(deny)
  expect(await mutate(ask, desktop)).toMatchObject({ ok: true })
  const added = { 'FOO-BAR': '1' }
  for (const [before, after] of [
    [{}, added],
    [added, {}]
  ] as const) {
    expect(
      await mutate(agentEnvironmentPatch('codex', before, after, process.platform), desktop)
    ).toMatchObject({ ok: true })
    expect(store.getSettings().agentDefaultEnv?.codex ?? {}).toEqual(after)
  }
  for (const name of ['BAD=NAME', 'BAD\0NAME', 'constructor', 'prototype', '__proto__']) {
    expect(
      await mutate(agentEnvironmentPatch('codex', {}, { [name]: '1' }, process.platform), desktop)
    ).toMatchObject(deny)
  }
  const stale = { GOOSE_MODE: 'auto' }
  expect(
    await mutate(
      agentEnvironmentPatch('goose', stale, { ...stale, EXTRA: 'ok' }, process.platform),
      desktop
    )
  ).toMatchObject({ ok: true })
  expect(store.getSettings().agentPermissionOverrides?.goose).toBe('ask')
  expect(
    await mutate(agentEnvironmentPatch('goose', stale, {}, process.platform), desktop)
  ).toMatchObject(deny)
  expect(await rpc({ agentWorkerHonorAgentPermission: { goose: false } }, desktop)).toMatchObject({
    ok: true
  })
  expect(store.getSettings().agentWorkerHonorAgentPermission).toEqual({ codex: true })
  expect(await mutate(row)).toMatchObject({ ok: true })
})

it('keeps a failed desktop launch edit private until a subsequent durable save', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  await store.flushPendingOrThrowAsync()
  const previous = store.getSettings().agentPermissionOverrides
  const observed: unknown[] = []
  store.onSettingsChanged(() => observed.push(store.getSettings().agentPermissionOverrides))
  const write = vi
    .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
    .mockImplementationOnce(() => {
      expect(store.getSettings().agentPermissionOverrides).toEqual(previous)
      throw new Error('disk full')
    })
  const save = () =>
    runtime.parts.commands.clientSettings.mutateAgentLaunch(
      { type: 'permission', agent: 'codex', choice: 'full-access' },
      true
    )
  try {
    await expect(save()).rejects.toThrow('disk full')
  } finally {
    write.mockRestore()
  }
  expect(store.getSettings().agentPermissionOverrides).toEqual(previous)
  expect(observed).toEqual([])
  await save()
  expect(observed).toEqual([{ ...previous, codex: 'full-access' }])
})

it('orders mixed hook writes and later revocations per worker agent', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  await store.updateSettingsAndFlush({
    agentPermissionDefault: 'auto',
    agentPermissionOverrides: { antigravity: 'full-access', claude: 'full-access' },
    agentWorkerHonorAgentPermission: { antigravity: true, claude: true },
    agentHookAdmission: { version: 3, phase: 'settled', autoOff: true }
  })
  const parent = { agent: 'codex', mode: 'auto' } as const
  const gate = store.workerPermissions.gate
  const earlier = gate.begin(new Set(['antigravity']))
  try {
    expect((await workerPermissionForLaunch(store, parent, 'claude')).mode).toBe('full-access')
  } finally {
    earlier.release()
  }
  const change = runtime.parts.commands.clientSettings.update(
    { agentWorkerHonorAgentPermission: { antigravity: false }, disabledTuiAgents: [] },
    true
  )
  const pending = workerPermissionForLaunch(store, parent, 'antigravity')
  expect((await pending).mode).toBe('auto')
  await change
})

it.each(['permission', 'permissions', 'nativeChatPermissionMode'] as const)(
  'revokes worker authority only for Auto compatibility rows and restores it on a failed %s save',
  async (path) => {
    const dataFile = join(directory, 'state.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const runtime = new OrcaRuntimeService(store)
    const original = {
      agentPermissionDefault: 'full-access',
      agentPermissionOverrides: { gemini: 'full-access' },
      agentWorkerHonorAgentPermission: { hermes: true, gemini: true }
    } as const
    await store.updateSettingsAndFlush(original)
    const launch = (agent: 'hermes' | 'gemini') =>
      workerPermissionForLaunch(store, { agent: 'codex', mode: 'auto' }, agent)
    expect((await launch('hermes')).mode).toBe('ask')
    const save = () =>
      path === 'nativeChatPermissionMode'
        ? runtime.parts.commands.clientSettings.update(
            {
              nativeChatPermissionMode: 'auto',
              agentWorkerHonorAgentPermission: { opencode: true, codex: true }
            },
            true
          )
        : runtime.parts.commands.clientSettings.mutateAgentLaunch(
            path === 'permission' ? { type: path, choice: 'auto' } : { type: path, mode: 'auto' },
            true
          )
    const write = vi
      .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      .mockImplementationOnce(() => {
        throw new Error('disk full')
      })
    try {
      await expect(save()).rejects.toThrow('disk full')
    } finally {
      write.mockRestore()
    }
    expect(store.getSettings().agentPermissionDefault).toBe('full-access')
    expect(store.getSettings().agentWorkerHonorAgentPermission).toEqual(
      original.agentWorkerHonorAgentPermission
    )
    expect(store.getSettings().agentPermissionOverrides).toEqual(original.agentPermissionOverrides)
    await save()
    const saved = readPersistedState(dataFile).settings
    expect(saved.agentPermissionOverrides).toMatchObject({
      hermes: 'full-access',
      gemini: 'full-access'
    })
    expect(saved.agentWorkerHonorAgentPermission).toEqual(
      path === 'nativeChatPermissionMode' ? { gemini: true, codex: true } : { gemini: true }
    )
    expect((await launch('hermes')).mode).toBe('ask')
    expect((await launch('gemini')).mode).toBe('full-access')
  }
)

it('does not authorize workers through compatibility rows seeded on an untouched host', async () => {
  const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
  const runtime = new OrcaRuntimeService(store)
  await store.updateSettingsAndFlush({
    agentPermissionDefault: 'full-access',
    agentPermissionOverrides: {},
    agentWorkerHonorAgentPermission: { hermes: true, gemini: true }
  })
  await runtime.parts.commands.clientSettings.mutateAgentLaunch(
    { type: 'seed-permission', choice: 'auto', overrides: {} },
    true
  )
  expect(store.getSettings().agentPermissionOverrides).toMatchObject({
    hermes: 'full-access',
    gemini: 'full-access'
  })
  expect(store.getSettings().agentWorkerHonorAgentPermission).toEqual({})
})
