import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
import { claudeNamingLaunchInputs } from '../../conversation-naming/claude-naming-invocation'
import { claudeConfigDirEnvPatch, withoutInheritedClaudeConfigDir } from './claude-config-dir-pin'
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
    const provA = providers.create({
      displayName: 'Org A',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5'
    })
    const provB = providers.create({
      displayName: 'Org B',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'http://127.0.0.1:4399',
      defaultModel: 'claude-haiku-4-5'
    })
    const keyA = 'sk-ant-mock-launch-a-111'
    const keyB = 'sk-ant-mock-launch-b-222'
    credentials.save({ providerId: provA.id, credentialRef: provA.credentialRef, apiKey: keyA })
    credentials.save({ providerId: provB.id, credentialRef: provB.credentialRef, apiKey: keyB })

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
    credentials.delete({ credentialRef: provA.credentialRef })
    await expect(
      resolver({
        identity: makeIdentity('sess-bot-a', folderWorkspaceKey('fw-a')),
        spawnToken: null
      })
    ).rejects.toThrow(/missing a stored API key/i)
  })

  it('preserves injected provider env while stripping conflicting host env through buildClaudeChildProcessEnv and naming inputs', async () => {
    const prov = providers.create({
      displayName: 'Isolated Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-haiku-5-5'
    })
    const fakeKey = 'sk-ant-fake-provider-only-key-999'
    credentials.save({ providerId: prov.id, credentialRef: prov.credentialRef, apiKey: fakeKey })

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
        findInitiatingBotSessionId: (sessionId) =>
          sessionId === 'sess-worker-iso' ? 'sess-bot-iso' : null,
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
})
