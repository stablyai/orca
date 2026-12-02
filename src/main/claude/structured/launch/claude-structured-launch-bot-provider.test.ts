import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFakePipedChild } from '../../../../shared/__fixtures__/fake-spawned-child'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../../../shared/secure-storage/secret-store'
import { BotProviderCredentialStore } from '../../../bots/bot-provider-credentials'
import { BotProviderStore } from '../../../bots/bot-provider-store'
import { createBotProviderSessionResolver } from '../../../bots/bot-provider-session-binding'
import { buildClaudeChildProcessEnv } from '../../child-process/claude-child-process-environment'
import { openClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import { claudeNamingLaunchInputs } from '../../conversation-naming/claude-naming-invocation'
import { claudeConfigDirEnvPatch, withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
import { claudeStructuredSpawnOptions } from './claude-structured-spawn-options'
import { BotProviderError } from '../../../../shared/bots/bot-provider-errors'
import { createClaudeStructuredLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'

function createMockSecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) =>
      Buffer.from(cipher.toString('utf8').slice('ENC:'.length), 'base64').toString('utf8'),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

function makeRecord(sessionId: string, workspaceId: string): AgentSessionRecord {
  const partial = {
    schemaVersion: 1,
    sessionId,
    provider: 'claude',
    location: { executionHostId: 'local', wslDistro: null, workspaceId },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/Users/example/.claude' },
    providerHandleChain: [],
    lease: { runtimeFence: 1 },
    createdAt: 1700000000000,
    updatedAt: 1700000000000
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AgentSessionRecord field read by claudeStructuredLaunchPart.
  return partial as unknown as AgentSessionRecord
}

function makeIdentity(sessionId: string, workspaceId: string) {
  return {
    sessionId,
    workspaceId,
    hostId: 'local',
    agent: 'claude',
    providerHandle: null
  } as const
}

function makeBot(id: string, folderWorkspaceId: string, execution?: Bot['execution']): Bot {
  return {
    id,
    name: id,
    hostId: 'local',
    folder: id,
    folderWorkspaceId,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...(execution ? { execution } : {})
  }
}

describe('claudeStructuredLaunchPart with Bot independent provider (A01, A04, A07)', () => {
  let tempRoot: string
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-claude-launch-bot-prov-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('isolates Bot A and Bot B Claude launches while keeping normal Claude sessions on host default auth', async () => {
    const provA = await providers.create({
      displayName: 'Org A',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5'
    })
    const provB = await providers.create({
      displayName: 'Org B',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'http://127.0.0.1:4399',
      defaultModel: 'claude-haiku-4-5'
    })
    await providers.markVerified(provB.id, 'http://127.0.0.1:4399')
    const keyA = 'sk-ant-mock-launch-a-111'
    const keyB = 'sk-ant-mock-launch-b-222'
    await credentials.save({
      providerId: provA.id,
      credentialRef: provA.credentialRef,
      apiKey: keyA
    })
    await credentials.save({
      providerId: provB.id,
      credentialRef: provB.credentialRef,
      apiKey: keyB
    })

    const botA = makeBot('bot-a', 'fw-a', {
      authMode: 'provider',
      providerId: provA.id,
      modelOverride: 'claude-opus-4-1'
    })
    const botB = makeBot('bot-b', 'fw-b', {
      authMode: 'provider',
      providerId: provB.id
    })
    const legacyBot = makeBot('bot-legacy', 'fw-legacy')

    const records = new Map<string, AgentSessionRecord>([
      ['sess-normal', makeRecord('sess-normal', 'repo::/tmp/normal')],
      ['sess-legacy', makeRecord('sess-legacy', folderWorkspaceKey('fw-legacy'))],
      ['sess-bot-a', makeRecord('sess-bot-a', folderWorkspaceKey('fw-a'))],
      ['sess-bot-b', makeRecord('sess-bot-b', folderWorkspaceKey('fw-b'))]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [botA, botB, legacyBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes')
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({
        PATH: '/usr/bin:/bin',
        HOME: '/Users/example',
        CLAUDE_CODE_OAUTH_TOKEN: 'host-sub-oauth-token',
        ANTHROPIC_AUTH_TOKEN: 'host-auth-token',
        ANTHROPIC_API_KEY: 'host-ambient-key',
        ANTHROPIC_BASE_URL: 'https://host-ambient.invalid'
      }),
      resolveBotProviderLaunch
    })

    const [launchNormal, launchLegacy, launchA, launchB] = await Promise.all([
      resolver({ identity: makeIdentity('sess-normal', 'repo::/tmp/normal'), spawnToken: null }),
      resolver({
        identity: makeIdentity('sess-legacy', folderWorkspaceKey('fw-legacy')),
        spawnToken: null
      }),
      resolver({
        identity: makeIdentity('sess-bot-a', folderWorkspaceKey('fw-a')),
        spawnToken: null
      }),
      resolver({
        identity: makeIdentity('sess-bot-b', folderWorkspaceKey('fw-b')),
        spawnToken: null
      })
    ])

    // Normal Claude session & legacy host_default bot keep host auth untouched (A01)
    expect(launchNormal.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('host-sub-oauth-token')
    expect(launchNormal.claudeConfigDir).toBe('/Users/example/.claude')
    expect(launchLegacy.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('host-sub-oauth-token')
    expect(launchLegacy.claudeConfigDir).toBe('/Users/example/.claude')

    // Bot A & Bot B get isolated API keys, endpoints, models, and clean CLAUDE_CONFIG_DIRs (A04, A07)
    expect(launchA.env.ANTHROPIC_API_KEY).toBe(keyA)
    expect(launchA.env.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(launchA.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(launchA.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(launchA.claudeConfigDir).toContain('bot-a')
    expect(launchA.claudeConfigDir).not.toBe('/Users/example/.claude')
    expect(launchA.options.model).toBe('claude-opus-4-1')
    expect(launchA.envToDelete).toContain('CLAUDE_CODE_OAUTH_TOKEN')

    expect(launchB.env.ANTHROPIC_API_KEY).toBe(keyB)
    expect(launchB.env.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4399')
    expect(launchB.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(launchB.claudeConfigDir).toContain('bot-b')
    expect(launchB.claudeConfigDir).not.toBe(launchA.claudeConfigDir)
    expect(launchB.options.model).toBe('claude-haiku-4-5')

    // Revoking Bot A's credential causes launch to fail closed (never falls back to host subscription)
    await credentials.delete({ credentialRef: provA.credentialRef })
    await expect(
      resolver({
        identity: makeIdentity('sess-bot-a', folderWorkspaceKey('fw-a')),
        spawnToken: null
      })
    ).rejects.toThrow(/missing a stored API key/i)
  })

  it('preserves injected provider env while stripping conflicting host env through buildClaudeChildProcessEnv and naming inputs', async () => {
    const prov = await providers.create({
      displayName: 'Isolated Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-haiku-5-5'
    })
    const fakeKey = 'sk-ant-fake-provider-only-key-999'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })

    const bot = makeBot('bot-iso', 'fw-iso', {
      authMode: 'provider',
      providerId: prov.id
    })

    const records = new Map<string, AgentSessionRecord>([
      ['sess-bot-iso', makeRecord('sess-bot-iso', folderWorkspaceKey('fw-iso'))],
      ['sess-worker-iso', makeRecord('sess-worker-iso', 'repo::/tmp/worker-wt')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [bot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes'),
      workerLineage: {
        resolveWorkerLineage: (sessionId) =>
          sessionId === 'sess-worker-iso'
            ? { status: 'resolved', creatorSessionId: 'sess-bot-iso' }
            : { status: 'not_worker' },
        getSessionWorkspaceId: (sessionId) =>
          sessionId === 'sess-bot-iso' ? folderWorkspaceKey('fw-iso') : null
      }
    })

    const contaminatedHostProcessEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/example',
      ANTHROPIC_API_KEY: 'sk-ant-fake-host-ambient-key',
      ANTHROPIC_AUTH_TOKEN: 'fake-host-auth-token',
      CLAUDE_CODE_OAUTH_TOKEN: 'fake-host-oauth-token',
      AWS_BEARER_TOKEN_BEDROCK: 'fake-host-bedrock-token',
      ANTHROPIC_BASE_URL: 'https://host-proxy.invalid',
      ANTHROPIC_CUSTOM_HEADERS: 'x-api-key: fake-host-header-key',
      CLAUDE_CONFIG_DIR: '/Users/example/.claude-host-override',
      ORCA_CLAUDE_PROFILE_POINTER: '/Users/example/.orca/profile-pointer',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1'
    }

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({
        PATH: '/usr/bin:/bin',
        HOME: '/Users/example',
        ANTHROPIC_API_KEY: 'sk-ant-fake-host-ambient-key',
        ANTHROPIC_AUTH_TOKEN: 'fake-host-auth-token',
        CLAUDE_CODE_OAUTH_TOKEN: 'fake-host-oauth-token',
        ANTHROPIC_BASE_URL: 'https://host-proxy.invalid',
        CLAUDE_CODE_USE_BEDROCK: '1'
      }),
      resolveBotProviderLaunch
    })

    for (const [sessionId, workspaceId] of [
      ['sess-bot-iso', folderWorkspaceKey('fw-iso')],
      ['sess-worker-iso', 'repo::/tmp/worker-wt']
    ] as const) {
      const launch = await resolver({
        identity: makeIdentity(sessionId, workspaceId),
        spawnToken: null
      })

      // Mirror openClaudeStreamJsonConnection's real child env construction.
      const finalChildEnv = buildClaudeChildProcessEnv(
        {
          ...launch.env,
          ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
        },
        {
          inheritedEnv: withoutInheritedClaudeConfigDir(contaminatedHostProcessEnv),
          envToDelete: launch.envToDelete
        }
      )

      expect(finalChildEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
      expect(finalChildEnv.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
      expect(finalChildEnv.CLAUDE_CONFIG_DIR).toBe(launch.claudeConfigDir)
      expect(finalChildEnv.CLAUDE_CONFIG_DIR).toContain('bot-iso')
      expect(finalChildEnv.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
      expect(finalChildEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
      expect(finalChildEnv.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
      expect(finalChildEnv.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()
      expect(finalChildEnv.ORCA_CLAUDE_PROFILE_POINTER).toBeUndefined()
      expect(finalChildEnv.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
      expect(finalChildEnv.CLAUDE_CODE_USE_VERTEX).toBeUndefined()
      expect(finalChildEnv.CLAUDE_CODE_USE_FOUNDRY).toBeUndefined()

      // Mirror claudeNamingLaunchInputs (secondary consumer of launch.envToDelete).
      const namingInputs = claudeNamingLaunchInputs(launch)
      expect(namingInputs.env.ANTHROPIC_API_KEY).toBe(fakeKey)
      expect(namingInputs.env.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
      expect(namingInputs.env.CLAUDE_CONFIG_DIR).toBe(launch.claudeConfigDir)
    }
  })

  it('strips CLAUDE_CODE_ENTRYPOINT from final child env in provider mode while keeping orca in host_default mode', async () => {
    const prov = await providers.create({
      displayName: 'Entrypoint Test Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-haiku-5-5'
    })
    const fakeKey = 'sk-ant-fake-entrypoint-key-777'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })

    const providerBot = makeBot('bot-prov-ep', 'fw-prov-ep', {
      authMode: 'provider',
      providerId: prov.id
    })
    const hostDefaultBot = makeBot('bot-host-ep', 'fw-host-ep', {
      authMode: 'host_default'
    })

    const records = new Map<string, AgentSessionRecord>([
      ['sess-prov-ep', makeRecord('sess-prov-ep', folderWorkspaceKey('fw-prov-ep'))],
      ['sess-worker-ep', makeRecord('sess-worker-ep', 'repo::/tmp/worker-ep')],
      ['sess-host-ep', makeRecord('sess-host-ep', folderWorkspaceKey('fw-host-ep'))],
      ['sess-normal-ep', makeRecord('sess-normal-ep', 'repo::/tmp/normal-ep')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot, hostDefaultBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes'),
      workerLineage: {
        resolveWorkerLineage: (sessionId) =>
          sessionId === 'sess-worker-ep'
            ? { status: 'resolved', creatorSessionId: 'sess-prov-ep' }
            : { status: 'not_worker' },
        getSessionWorkspaceId: (sessionId) =>
          sessionId === 'sess-prov-ep' ? folderWorkspaceKey('fw-prov-ep') : null
      }
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({
        PATH: '/usr/bin:/bin',
        HOME: '/Users/example',
        CLAUDE_CODE_ENTRYPOINT: 'orca'
      }),
      resolveBotProviderLaunch
    })

    const captureSpawnedEnv = async (
      sessionId: string,
      workspaceId: string
    ): Promise<Record<string, string | undefined>> => {
      const launch = await resolver({
        identity: makeIdentity(sessionId, workspaceId),
        spawnToken: null
      })
      let capturedEnv: Record<string, string | undefined> | undefined
      const child = createFakePipedChild(54321)
      child.kill.mockImplementation(() => false)
      const connection = await openClaudeStreamJsonConnection(
        {
          pathToClaudeCodeExecutable: launch.pathToClaudeCodeExecutable,
          prefixArgs: launch.prefixArgs,
          options: launch.options,
          cwd: launch.cwd,
          env: {
            ...launch.env,
            ...claudeConfigDirEnvPatch(launch.claudeConfigDir, { env: launch.env })
          },
          ...(launch.envToDelete ? { envToDelete: launch.envToDelete } : {}),
          ...(launch.omitClaudeEntrypoint ? { omitClaudeEntrypoint: true as const } : {})
        },
        {},
        (spec) => {
          capturedEnv = { ...spec.env }
          return child
        }
      )
      child.emit('exit', 0, null)
      child.emit('close', 0, null)
      child.stdout.end()
      child.stderr.end()
      await connection.close()
      if (!capturedEnv) {
        throw new Error(`spawnImpl did not run for ${sessionId}`)
      }
      return capturedEnv
    }

    // Provider mode (direct Bot + Bot-spawned Worker): final child env must omit CLAUDE_CODE_ENTRYPOINT
    for (const [sessionId, workspaceId] of [
      ['sess-prov-ep', folderWorkspaceKey('fw-prov-ep')],
      ['sess-worker-ep', 'repo::/tmp/worker-ep']
    ] as const) {
      const spawnedEnv = await captureSpawnedEnv(sessionId, workspaceId)
      expect('CLAUDE_CODE_ENTRYPOINT' in spawnedEnv).toBe(false)
      expect(spawnedEnv.CLAUDE_CODE_ENTRYPOINT).toBeUndefined()
      expect(spawnedEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
      expect(spawnedEnv.ORCA_BOT_PROVIDER_ID).toBe(prov.id)
    }

    // host_default Bot + normal Claude session: CLAUDE_CODE_ENTRYPOINT stays 'orca'
    for (const [sessionId, workspaceId] of [
      ['sess-host-ep', folderWorkspaceKey('fw-host-ep')],
      ['sess-normal-ep', 'repo::/tmp/normal-ep']
    ] as const) {
      const spawnedEnv = await captureSpawnedEnv(sessionId, workspaceId)
      expect(spawnedEnv.CLAUDE_CODE_ENTRYPOINT).toBe('orca')
    }
  })

  it('restricts settingSources to isolated user dir and strips --settings in provider mode while keeping default sources for host_default (H6) and strips H7 env case-insensitively on Windows', async () => {
    const prov = await providers.create({
      displayName: 'Settings Isolation Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-fake-h6-h7-key'
    })
    const providerBot = makeBot('bot-h6', 'fw-h6', {
      authMode: 'provider',
      providerId: prov.id
    })
    const records = new Map<string, AgentSessionRecord>([
      ['sess-bot-h6', makeRecord('sess-bot-h6', folderWorkspaceKey('fw-h6'))],
      ['sess-normal-h6', makeRecord('sess-normal-h6', 'repo::/tmp/normal-h6')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes')
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => ['--settings', '/tmp/project-override.json'],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const providerLaunch = await resolver({
      identity: makeIdentity('sess-bot-h6', folderWorkspaceKey('fw-h6')),
      spawnToken: null
    })
    const normalLaunch = await resolver({
      identity: makeIdentity('sess-normal-h6', 'repo::/tmp/normal-h6'),
      spawnToken: null
    })

    // H6: provider mode loads only isolated user settings (CLAUDE_CONFIG_DIR), never project/local or --settings
    expect(providerLaunch.options.settingSources).toEqual(['user'])
    expect(providerLaunch.options.extraArgs?.settings).toBeUndefined()
    // Normal session keeps default user/project/local sources
    expect(normalLaunch.options.settingSources).toEqual(['user', 'project', 'local'])
    expect(normalLaunch.options.extraArgs?.settings).toBe('/tmp/project-override.json')

    // Verify actual SDK CLI argv carries --setting-sources user (no project/local)
    let capturedArgs: readonly string[] | undefined
    const child = createFakePipedChild(65432)
    child.kill.mockImplementation(() => false)
    const conn = await openClaudeStreamJsonConnection(
      {
        pathToClaudeCodeExecutable: providerLaunch.pathToClaudeCodeExecutable,
        prefixArgs: providerLaunch.prefixArgs,
        options: providerLaunch.options,
        cwd: providerLaunch.cwd,
        env: providerLaunch.env,
        envToDelete: providerLaunch.envToDelete,
        omitClaudeEntrypoint: providerLaunch.omitClaudeEntrypoint
      },
      {},
      (spec) => {
        capturedArgs = spec.args
        return child
      }
    )
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
    child.stdout.end()
    child.stderr.end()
    await conn.close()
    expect(capturedArgs?.filter((arg) => arg.startsWith('--setting-sources'))).toEqual([
      '--setting-sources=user'
    ])
    expect(capturedArgs?.some((arg) => arg.startsWith('--settings'))).toBe(false)
    expect(capturedArgs).not.toContain('/tmp/project-override.json')

    // H7: buildClaudeChildProcessEnv deletes envToDelete case-insensitively on Windows
    const winChildEnv = buildClaudeChildProcessEnv(
      {
        ...providerLaunch.env,
        ...claudeConfigDirEnvPatch(providerLaunch.claudeConfigDir, { env: providerLaunch.env })
      },
      {
        inheritedEnv: {
          Path: 'C:\\Windows\\System32',
          claude_code_use_anthropic_aws: '1',
          Claude_Code_Use_Anthropic_Google_Cloud: '1',
          claude_code_use_mantle: '1',
          anthropic_foundry_api_key: 'win-foundry-leak',
          Claude_Code_Api_Key_Helper: 'win-helper-leak'
        },
        envToDelete: providerLaunch.envToDelete,
        platform: 'win32'
      }
    )
    expect(winChildEnv.claude_code_use_anthropic_aws).toBeUndefined()
    expect(winChildEnv.Claude_Code_Use_Anthropic_Google_Cloud).toBeUndefined()
    expect(winChildEnv.claude_code_use_mantle).toBeUndefined()
    expect(winChildEnv.anthropic_foundry_api_key).toBeUndefined()
    expect(winChildEnv.Claude_Code_Api_Key_Helper).toBeUndefined()
    expect(winChildEnv.ANTHROPIC_API_KEY).toBe('sk-ant-fake-h6-h7-key')
  })

  it('prevents Worker host model seed and bot.launch.model from overriding Bot modelOverride or Provider defaultModel (M1)', async () => {
    const prov = await providers.create({
      displayName: 'M1 Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      defaultModel: 'claude-haiku-4-5'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-fake-m1-key'
    })

    const botDefaultModel: Bot = {
      ...makeBot('bot-m1-default', 'fw-m1-default', { authMode: 'provider', providerId: prov.id }),
      launch: { model: 'host-bot-launch-model' }
    }
    const botOverrideModel: Bot = {
      ...makeBot('bot-m1-override', 'fw-m1-override', {
        authMode: 'provider',
        providerId: prov.id,
        modelOverride: 'claude-sonnet-4-5'
      }),
      launch: { model: 'host-bot-launch-model' }
    }

    const records = new Map<string, AgentSessionRecord>([
      ['sess-worker-m1-default', makeRecord('sess-worker-m1-default', 'repo::/tmp/wt-m1-1')],
      ['sess-worker-m1-override', makeRecord('sess-worker-m1-override', 'repo::/tmp/wt-m1-2')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [botDefaultModel, botOverrideModel],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes'),
      workerLineage: {
        resolveWorkerLineage: (sessionId) =>
          sessionId === 'sess-worker-m1-default'
            ? { status: 'resolved', creatorSessionId: 'creator-m1-default' }
            : sessionId === 'sess-worker-m1-override'
              ? { status: 'resolved', creatorSessionId: 'creator-m1-override' }
              : { status: 'not_worker' },
        getSessionWorkspaceId: (sessionId) =>
          sessionId === 'creator-m1-default'
            ? folderWorkspaceKey('fw-m1-default')
            : sessionId === 'creator-m1-override'
              ? folderWorkspaceKey('fw-m1-override')
              : null
      }
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => ['--model', 'host-cli-arg-model'],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const defaultLaunch = await resolver({
      identity: makeIdentity('sess-worker-m1-default', 'repo::/tmp/wt-m1-1'),
      spawnToken: null
    })
    const defaultSpawn = claudeStructuredSpawnOptions({
      launch: defaultLaunch,
      saved: { model: 'host-worker-seed-model' },
      effortFlag: 'unknown',
      flagSettingsControl: 'unknown'
    })
    expect(defaultSpawn.sdkOptions.model).toBe('claude-haiku-4-5')

    const overrideLaunch = await resolver({
      identity: makeIdentity('sess-worker-m1-override', 'repo::/tmp/wt-m1-2'),
      spawnToken: null
    })
    const overrideSpawn = claudeStructuredSpawnOptions({
      launch: overrideLaunch,
      saved: { model: 'host-worker-seed-model' },
      effortFlag: 'unknown',
      flagSettingsControl: 'unknown'
    })
    expect(overrideSpawn.sdkOptions.model).toBe('claude-sonnet-4-5')
  })

  it('enables --strict-mcp-config and strips configured --mcp-config in provider mode to block project .mcp.json (M6)', async () => {
    const prov = await providers.create({
      displayName: 'M6 Strict MCP Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-fake-m6-key'
    })
    const providerBot = makeBot('bot-m6', 'fw-m6', { authMode: 'provider', providerId: prov.id })
    const records = new Map<string, AgentSessionRecord>([
      ['sess-bot-m6', makeRecord('sess-bot-m6', folderWorkspaceKey('fw-m6'))],
      ['sess-normal-m6', makeRecord('sess-normal-m6', 'repo::/tmp/normal-m6')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes')
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => ['--mcp-config', '/tmp/host-project.mcp.json'],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const providerLaunch = await resolver({
      identity: makeIdentity('sess-bot-m6', folderWorkspaceKey('fw-m6')),
      spawnToken: null
    })
    const normalLaunch = await resolver({
      identity: makeIdentity('sess-normal-m6', 'repo::/tmp/normal-m6'),
      spawnToken: null
    })

    expect(providerLaunch.options.strictMcpConfig).toBe(true)
    expect(providerLaunch.options.extraArgs?.['mcp-config']).toBeUndefined()
    expect(normalLaunch.options.strictMcpConfig).toBeUndefined()

    let capturedArgs: readonly string[] | undefined
    const child = createFakePipedChild(65433)
    child.kill.mockImplementation(() => false)
    const conn = await openClaudeStreamJsonConnection(
      {
        pathToClaudeCodeExecutable: providerLaunch.pathToClaudeCodeExecutable,
        prefixArgs: providerLaunch.prefixArgs,
        options: providerLaunch.options,
        cwd: providerLaunch.cwd,
        env: providerLaunch.env,
        envToDelete: providerLaunch.envToDelete,
        omitClaudeEntrypoint: providerLaunch.omitClaudeEntrypoint
      },
      {},
      (spec) => {
        capturedArgs = spec.args
        return child
      }
    )
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
    child.stdout.end()
    child.stderr.end()
    await conn.close()
    expect(capturedArgs).toContain('--strict-mcp-config')
    expect(capturedArgs).not.toContain('/tmp/host-project.mcp.json')
  })

  it('throws instead of falling back to host_default binding when providerPlan configVersion is null (M9)', async () => {
    const record = makeRecord('sess-m9', folderWorkspaceKey('fw-m9'))
    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch: async () => ({
        context: Object.freeze({
          botId: 'bot-m9',
          runId: 'run-m9',
          executionHostId: 'local',
          authMode: 'provider',
          resolvedProviderId: 'prov-m9',
          adapter: 'claude',
          protocol: 'anthropic-messages',
          baseUrl: 'https://api.anthropic.com',
          effectiveModel: null,
          configVersion: null,
          credentialRef: 'cred-m9'
        }),
        isolatedConfigDir: join(tempRoot, 'isolated-m9'),
        effectiveModel: null,
        envToDelete: [],
        envToInject: {
          ANTHROPIC_API_KEY: 'sk-ant-fake-m9',
          ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
          CLAUDE_CONFIG_DIR: join(tempRoot, 'isolated-m9')
        }
      })
    })

    await expect(
      resolver({
        identity: makeIdentity('sess-m9', folderWorkspaceKey('fw-m9')),
        spawnToken: null
      })
    ).rejects.toThrowError(BotProviderError)
  })

  it('strips envToDelete and provider prefixes case-insensitively on Windows and pins user-only settings in claudeNamingLaunchInputs (M4, M5)', async () => {
    const prov = await providers.create({
      displayName: 'M4 Naming Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    const fakeKey = 'sk-ant-fake-m4-naming-key'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })
    const providerBot = makeBot('bot-m4', 'fw-m4', { authMode: 'provider', providerId: prov.id })
    const records = new Map<string, AgentSessionRecord>([
      ['sess-bot-m4', makeRecord('sess-bot-m4', folderWorkspaceKey('fw-m4'))],
      ['sess-normal-m4', makeRecord('sess-normal-m4', 'repo::/tmp/normal-m4')]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-homes')
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => ['--settings', '/tmp/project-settings.json'],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const providerLaunch = await resolver({
      identity: makeIdentity('sess-bot-m4', folderWorkspaceKey('fw-m4')),
      spawnToken: null
    })
    const normalLaunch = await resolver({
      identity: makeIdentity('sess-normal-m4', 'repo::/tmp/normal-m4'),
      spawnToken: null
    })

    const winInheritedEnv: NodeJS.ProcessEnv = {
      Path: 'C:\\Windows\\System32',
      Claude_Code_Oauth_Token: 'win-oauth-leak',
      Claude_Code_Use_Future_Cloud: '1',
      claude_code_skip_future_check: '1',
      Anthropic_Future_Header: 'win-future-header',
      Aws_Access_Key_Id: 'AKIAWINNAMING',
      Google_Application_Credentials: 'C:\\adc.json'
    }

    const namingInputs = claudeNamingLaunchInputs(providerLaunch, {
      inheritedEnv: winInheritedEnv,
      platform: 'win32'
    })
    expect(namingInputs.env.Claude_Code_Oauth_Token).toBeUndefined()
    expect(namingInputs.env.Claude_Code_Use_Future_Cloud).toBeUndefined()
    expect(namingInputs.env.claude_code_skip_future_check).toBeUndefined()
    expect(namingInputs.env.Anthropic_Future_Header).toBeUndefined()
    expect(namingInputs.env.Aws_Access_Key_Id).toBeUndefined()
    expect(namingInputs.env.Google_Application_Credentials).toBeUndefined()
    expect(namingInputs.env.ANTHROPIC_API_KEY).toBe(fakeKey)
    expect(namingInputs.env.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(namingInputs.extraArgs['setting-sources']).toBe('user')
    expect(namingInputs.extraArgs.settings).toBeUndefined()

    const normalNaming = claudeNamingLaunchInputs(normalLaunch)
    expect(normalNaming.extraArgs['setting-sources']).toBeUndefined()
  })
})
