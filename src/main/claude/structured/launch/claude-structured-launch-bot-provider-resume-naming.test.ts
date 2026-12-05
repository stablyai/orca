import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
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
import {
  claudeNamingInvocation,
  claudeNamingLaunchInputs
} from '../../conversation-naming/claude-naming-invocation'
import { BotProviderError } from '../../../../shared/bots/bot-provider-errors'
import { structuredAgentCommandPlan } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveClaudeStreamJsonChildEnv } from './claude-bot-provider-launch'
import { filterProviderIsolatedClaudeArgs } from './claude-discovery-options'
import { createClaudeStructuredLaunchResolver } from '../../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import type { StructuredAgentLaunchSources } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'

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

function makeRecord(
  sessionId: string,
  workspaceId: string,
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const partial = {
    schemaVersion: 1,
    sessionId,
    provider: 'claude',
    location: { executionHostId: 'local', wslDistro: null, workspaceId },
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/Users/example/.claude' },
    providerHandleChain: [],
    lease: { runtimeFence: 1 },
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every AgentSessionRecord field read by claudeStructuredLaunchPart and claudeNamingInvocation.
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

describe('claudeStructuredLaunchPart Bot provider resume & naming isolation (N2, N6)', () => {
  let tempRoot: string
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-claude-launch-bot-prov-rn-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('starts a fresh session without --resume when binding or switching to a provider whose isolated config dir has no transcript, and never copies host transcripts (N2)', async () => {
    const provA = await providers.create({
      displayName: 'Provider A (N2)',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    const provB = await providers.create({
      displayName: 'Provider B (N2)',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: provA.id,
      credentialRef: provA.credentialRef,
      apiKey: 'sk-ant-fake-n2-provider-a'
    })
    await credentials.save({
      providerId: provB.id,
      credentialRef: provB.credentialRef,
      apiKey: 'sk-ant-fake-n2-provider-b'
    })

    const workspaceCwd = join(tempRoot, 'bot-n2-cwd')
    const hostClaudeDir = join(tempRoot, 'host-claude')
    const isolatedRoot = join(tempRoot, 'isolated-n2')
    const oldProviderSessionId = '11111111-2222-4333-8444-555555555555'
    const oldLeafUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

    const hostProjectBucket = join(hostClaudeDir, 'projects', 'bot-n2-bucket')
    mkdirSync(hostProjectBucket, { recursive: true })
    mkdirSync(workspaceCwd, { recursive: true })
    writeFileSync(
      join(hostProjectBucket, `${oldProviderSessionId}.jsonl`),
      '{"type":"assistant","uuid":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}\n',
      'utf8'
    )

    const existingHandle = claudeProviderHandle(oldProviderSessionId, oldLeafUuid)
    const hostAuthRecord = makeRecord('sess-bot-n2-host', folderWorkspaceKey('fw-n2'), {
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: hostClaudeDir },
      providerHandleChain: [
        {
          linkId: 'link-n2-host',
          handle: existingHandle,
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1700000001000
        }
      ]
    })
    const baseRecord = makeRecord('sess-bot-n2', folderWorkspaceKey('fw-n2'), {
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: hostClaudeDir },
      launchedAccount: {
        fence: 1,
        accountHome: {
          variable: 'CLAUDE_CONFIG_DIR',
          path: join(tempRoot, 'bot-provider-profiles', 'bot-n2', 'prov-prev', 'ep')
        }
      },
      providerHandleChain: [
        {
          linkId: 'link-n2-1',
          handle: existingHandle,
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1700000001000
        }
      ]
    })

    let activeBot = makeBot('bot-n2', 'fw-n2', { authMode: 'provider', providerId: provA.id })
    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [activeBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: isolatedRoot
    })

    // 0. Pre-existing host-authenticated record must be refused rather than launched with Provider A credentials.
    await expect(resolveBotProviderLaunch(hostAuthRecord)).rejects.toThrowError(
      /prior host-authenticated history/
    )

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: () => baseRecord,
        pinLaunchDirectory: async () => baseRecord
      },
      resolveWorkspacePath: async () => workspaceCwd,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const identity = {
      sessionId: 'sess-bot-n2',
      workspaceId: folderWorkspaceKey('fw-n2'),
      hostId: 'local' as const,
      agent: 'claude' as const,
      providerHandle: existingHandle
    }

    // 1. Switching host_default -> Provider A: isolated dir is empty -> must start fresh without --resume
    const launchA = await resolver({ identity, spawnToken: null })
    expect(launchA.resumesTranscript).toBe(false)
    expect(launchA.options.resume).toBeUndefined()
    expect(launchA.options.sessionId).toBe(oldProviderSessionId)
    expect(launchA.resumeLeafUuid).toBeNull()
    expect(existsSync(join(launchA.claudeConfigDir, 'projects'))).toBe(false)

    // 2. Once Provider A writes a transcript inside its own isolated dir, resuming Provider A uses --resume
    const provABucket = join(launchA.claudeConfigDir, 'projects', 'bot-n2-bucket')
    mkdirSync(provABucket, { recursive: true })
    writeFileSync(
      join(provABucket, `${oldProviderSessionId}.jsonl`),
      '{"type":"assistant","uuid":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"}\n',
      'utf8'
    )
    const launchAResume = await resolver({ identity, spawnToken: null })
    expect(launchAResume.resumesTranscript).toBe(true)
    expect(launchAResume.options.resume).toBe(oldProviderSessionId)
    expect(launchAResume.options.sessionId).toBeUndefined()

    // 3. Rebinding Provider A -> Provider B: Provider B's isolated dir has no transcript -> must start fresh without --resume
    activeBot = makeBot('bot-n2', 'fw-n2', { authMode: 'provider', providerId: provB.id })
    const launchB = await resolver({ identity, spawnToken: null })
    expect(launchB.resumesTranscript).toBe(false)
    expect(launchB.options.resume).toBeUndefined()
    expect(launchB.options.sessionId).toBe(oldProviderSessionId)
    expect(existsSync(join(launchB.claudeConfigDir, 'projects'))).toBe(false)
  })

  it('adds --strict-mcp-config in both claudeNamingInvocation and claudeNamingLaunchInputs in provider mode while leaving host_default untouched (N6)', async () => {
    const prov = await providers.create({
      displayName: 'N6 Naming Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-fake-n6-naming-key'
    })
    const providerBot = makeBot('bot-n6', 'fw-n6', { authMode: 'provider', providerId: prov.id })
    const providerRecord = makeRecord('sess-bot-n6', folderWorkspaceKey('fw-n6'))
    const normalRecord = makeRecord('sess-normal-n6', 'repo::/tmp/normal-n6')
    const records = new Map<string, AgentSessionRecord>([
      [providerRecord.sessionId, providerRecord],
      [normalRecord.sessionId, normalRecord]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-n6')
    })

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => ['--mcp-config', '/tmp/host.mcp.json'],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const providerLaunch = await resolver({
      identity: makeIdentity(providerRecord.sessionId, folderWorkspaceKey('fw-n6')),
      spawnToken: null
    })
    const normalLaunch = await resolver({
      identity: makeIdentity(normalRecord.sessionId, 'repo::/tmp/normal-n6'),
      spawnToken: null
    })

    const providerNamingFromLaunch = claudeNamingLaunchInputs(providerLaunch)
    expect(Object.hasOwn(providerNamingFromLaunch.extraArgs, 'strict-mcp-config')).toBe(true)
    expect(providerNamingFromLaunch.extraArgs['strict-mcp-config']).toBeNull()
    expect(providerNamingFromLaunch.extraArgs['mcp-config']).toBeUndefined()

    const normalNamingFromLaunch = claudeNamingLaunchInputs(normalLaunch)
    expect(Object.hasOwn(normalNamingFromLaunch.extraArgs, 'strict-mcp-config')).toBe(false)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claudeNamingInvocation only reads resolveWorkspacePath, resolveBaseEnvironment, and resolveBotProviderLaunch from StructuredAgentLaunchSources.
    const namingSources = {
      resolveWorkspacePath: async () => tempRoot,
      resolveBaseEnvironment: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    } as unknown as StructuredAgentLaunchSources

    const snapshotNaming = claudeNamingInvocation(
      namingSources,
      () => ['--mcp-config', '/tmp/host.mcp.json'],
      () => ({ command: '/usr/local/bin/claude', prefixArgs: [] })
    )

    const providerNamingSnapshot = await snapshotNaming(providerRecord)
    expect(Object.hasOwn(providerNamingSnapshot.extraArgs, 'strict-mcp-config')).toBe(true)
    expect(providerNamingSnapshot.extraArgs['strict-mcp-config']).toBeNull()
    expect(providerNamingSnapshot.extraArgs['mcp-config']).toBeUndefined()

    const normalNamingSnapshot = await snapshotNaming(normalRecord)
    expect(Object.hasOwn(normalNamingSnapshot.extraArgs, 'strict-mcp-config')).toBe(false)
    expect(normalNamingSnapshot.extraArgs['mcp-config']).toBe('/tmp/host.mcp.json')
  })

  it('starts a fresh session without --resume when the same provider updates its baseUrl', async () => {
    const prov = await providers.create({
      displayName: 'Mutable Endpoint Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://gateway-a.example.com'
    })
    await providers.markVerified(prov.id, 'https://gateway-a.example.com')
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-fake-baseurl-change-key'
    })

    const workspaceCwd = join(tempRoot, 'bot-baseurl-cwd')
    mkdirSync(workspaceCwd, { recursive: true })
    const isolatedRoot = join(tempRoot, 'isolated-baseurl')
    const oldProviderSessionId = '22222222-3333-4444-8555-666666666666'
    const oldLeafUuid = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff'
    const existingHandle = claudeProviderHandle(oldProviderSessionId, oldLeafUuid)
    const bot = makeBot('bot-baseurl', 'fw-baseurl', { authMode: 'provider', providerId: prov.id })
    const record = makeRecord('sess-bot-baseurl', folderWorkspaceKey('fw-baseurl'), {
      launchedAccount: {
        fence: 1,
        accountHome: {
          variable: 'CLAUDE_CONFIG_DIR',
          path: join(tempRoot, 'bot-provider-profiles', 'bot-baseurl', prov.id, 'gateway-a')
        }
      },
      providerHandleChain: [
        {
          linkId: 'link-baseurl-1',
          handle: existingHandle,
          origin: 'created',
          mintedAtFence: 1,
          observedAt: 1700000001000
        }
      ]
    })

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [bot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: isolatedRoot
    })
    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => workspaceCwd,
      resolveCommand: () => ({ command: '/usr/local/bin/claude', prefixArgs: [] }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })
    const identity = {
      sessionId: 'sess-bot-baseurl',
      workspaceId: folderWorkspaceKey('fw-baseurl'),
      hostId: 'local' as const,
      agent: 'claude' as const,
      providerHandle: existingHandle
    }

    // 1. First launch on gateway-a -> write transcript -> second launch on same gateway-a resumes
    const launchA1 = await resolver({ identity, spawnToken: null })
    const bucketA = join(launchA1.claudeConfigDir, 'projects', 'bot-baseurl-bucket')
    mkdirSync(bucketA, { recursive: true })
    writeFileSync(
      join(bucketA, `${oldProviderSessionId}.jsonl`),
      '{"type":"assistant","uuid":"bbbbbbbb-cccc-4ddd-8eee-ffffffffffff"}\n',
      'utf8'
    )
    const launchA2 = await resolver({ identity, spawnToken: null })
    expect(launchA2.resumesTranscript).toBe(true)
    expect(launchA2.options.resume).toBe(oldProviderSessionId)

    // 2. Update the SAME provider's baseUrl to gateway-b and verify it -> must NOT --resume old gateway-a transcript
    await providers.update(prov.id, { baseUrl: 'https://gateway-b.example.com' })
    await providers.markVerified(prov.id, 'https://gateway-b.example.com')

    const launchB = await resolver({ identity, spawnToken: null })
    expect(launchB.claudeConfigDir).not.toBe(launchA1.claudeConfigDir)
    expect(launchB.resumesTranscript).toBe(false)
    expect(launchB.options.resume).toBeUndefined()
    expect(launchB.options.sessionId).toBe(oldProviderSessionId)
  })

  it('filters prefixArgs from global Claude Command (e.g. claude --settings /path/host.json) in provider mode while keeping host_default untouched (S2)', async () => {
    const prov = await providers.create({
      displayName: 'S2 PrefixArgs Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      defaultModel: 'claude-haiku-4-5'
    })
    const fakeKey = 'sk-ant-fake-s2-prefix-args-key'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: fakeKey
    })
    const providerBot = makeBot('bot-s2', 'fw-s2', { authMode: 'provider', providerId: prov.id })
    const hostBot = makeBot('bot-s2-host', 'fw-s2-host', { authMode: 'host_default' })
    const records = new Map<string, AgentSessionRecord>([
      ['sess-bot-s2', makeRecord('sess-bot-s2', folderWorkspaceKey('fw-s2'))],
      ['sess-host-s2', makeRecord('sess-host-s2', folderWorkspaceKey('fw-s2-host'))]
    ])

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [providerBot, hostBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'isolated-s2')
    })

    const cmdPlan = structuredAgentCommandPlan(
      'claude --settings /path/host.json --settings=/path/host2.json --mcp-config /path/host.mcp.json --setting-sources user,project,local --model claude-opus-4-1 -m claude-sonnet-4-5 --verbose',
      'darwin'
    )
    expect(cmdPlan).not.toBeNull()

    const resolver = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: (id) => records.get(id) ?? null,
        pinLaunchDirectory: async (id) => records.get(id)!
      },
      resolveWorkspacePath: async () => tempRoot,
      resolveCommand: () => ({
        command: '/usr/local/bin/claude',
        prefixArgs: cmdPlan!.prefixArgs
      }),
      resolveLaunchArgs: () => [],
      resolveAuthPolicy: () => ({ account: 'system' }),
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin', HOME: '/Users/example' }),
      resolveBotProviderLaunch
    })

    const providerLaunch = await resolver({
      identity: makeIdentity('sess-bot-s2', folderWorkspaceKey('fw-s2')),
      spawnToken: null
    })
    expect(providerLaunch.prefixArgs).toEqual(['--verbose'])

    const hostLaunch = await resolver({
      identity: makeIdentity('sess-host-s2', folderWorkspaceKey('fw-s2-host')),
      spawnToken: null
    })
    expect(hostLaunch.prefixArgs).toContain('--settings')
    expect(hostLaunch.prefixArgs).toContain('/path/host.json')
    expect(hostLaunch.prefixArgs).toContain('--mcp-config')
    expect(hostLaunch.prefixArgs).toContain('--setting-sources')
    expect(hostLaunch.prefixArgs).toContain('--model')
  })

  it('refuses to launch in provider mode when withoutRejectedClaudeApiKey strips ANTHROPIC_API_KEY instead of falling back to host login (S3)', async () => {
    const fakeKey = 'sk-ant-fake-s3-rejected-key-0123456789abcdef'
    const isolatedDir = join(tempRoot, 's3-isolated-home')
    mkdirSync(isolatedDir, { recursive: true })
    writeFileSync(
      join(isolatedDir, '.claude.json'),
      JSON.stringify({
        customApiKeyResponses: {
          approved: [],
          rejected: [fakeKey.slice(-20)]
        }
      }),
      'utf8'
    )

    // Provider mode MUST fail closed with BotProviderError instead of launching without ANTHROPIC_API_KEY
    await expect(
      resolveClaudeStreamJsonChildEnv({
        env: {
          PATH: '/usr/bin:/bin',
          HOME: isolatedDir,
          CLAUDE_CONFIG_DIR: isolatedDir,
          ANTHROPIC_API_KEY: fakeKey,
          ANTHROPIC_BASE_URL: 'https://api.anthropic.com'
        },
        botProviderBinding: {
          authMode: 'provider',
          providerId: 'prov-s3',
          configVersion: 1
        },
        omitClaudeEntrypoint: true
      })
    ).rejects.toThrowError(BotProviderError)

    // host_default / ordinary mode keeps existing withoutRejectedClaudeApiKey stripping behavior without throwing
    const hostEnv = await resolveClaudeStreamJsonChildEnv({
      env: {
        PATH: '/usr/bin:/bin',
        HOME: isolatedDir,
        CLAUDE_CONFIG_DIR: isolatedDir,
        ANTHROPIC_API_KEY: fakeKey
      }
    })
    expect(hostEnv.ANTHROPIC_API_KEY).toBeUndefined()
  })

  it('filterProviderIsolatedClaudeArgs consumes at most one value per blocked flag and preserves trailing positional arguments (M1)', () => {
    expect(
      filterProviderIsolatedClaudeArgs(['--settings', '/path/host.json', 'pos1', 'pos2'])
    ).toEqual(['pos1', 'pos2'])
    expect(filterProviderIsolatedClaudeArgs(['--settings=/path/host.json', 'pos1'])).toEqual([
      'pos1'
    ])
    expect(
      filterProviderIsolatedClaudeArgs([
        '--mcp-config',
        '/path/mcp.json',
        'pos-after-mcp',
        '--model',
        'claude-opus-4-1',
        'pos-after-model',
        '-m',
        'haiku',
        'pos-after-short-m',
        '--fallback-model',
        'sonnet',
        'pos-after-fallback',
        '--setting-sources',
        'user,project',
        'pos-after-sources',
        '--verbose'
      ])
    ).toEqual([
      'pos-after-mcp',
      'pos-after-model',
      'pos-after-short-m',
      'pos-after-fallback',
      'pos-after-sources',
      '--verbose'
    ])
    expect(filterProviderIsolatedClaudeArgs(['--model', '--verbose', 'pos-after-flag'])).toEqual([
      '--verbose',
      'pos-after-flag'
    ])
    expect(
      filterProviderIsolatedClaudeArgs(['--model=opus', 'pos1', '--', '--model', 'kept-after-sep'])
    ).toEqual(['pos1', '--', '--model', 'kept-after-sep'])
    expect(filterProviderIsolatedClaudeArgs(['--verbose', '--settings'])).toEqual(['--verbose'])
  })
})
