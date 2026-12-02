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
})
