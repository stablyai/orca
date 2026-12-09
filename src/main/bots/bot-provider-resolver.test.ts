import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import type { Bot } from '../../shared/bot-types'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { BotProviderStore, botProvidersFilePath } from './bot-provider-store'
import { resolveBotExecutionContext } from './bot-provider-resolver'
import { resolveBotStartOptions } from './bot-start-options'
import {
  applyBotProviderLaunchEnv,
  ensureBotProviderIsolatedConfigDir
} from './bot-provider-launch-env'

function createMockSecretStore(): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plainText: string) =>
      Buffer.from(`ENC_MOCK:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (cipher: Buffer) =>
      Buffer.from(cipher.toString('utf8').slice('ENC_MOCK:'.length), 'base64').toString('utf8'),
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' })
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: overrides.id ?? 'bot-1',
    name: overrides.name ?? 'Alpha Bot',
    hostId: 'local',
    folder: overrides.folder ?? 'alpha-bot',
    folderWorkspaceId: overrides.folderWorkspaceId ?? 'fw-alpha',
    agent: overrides.agent ?? 'claude',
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
    ...overrides
  }
}

describe('BotProviderStore, Resolver & Launch Env Isolation (A01, A04, A06, A07, A08, A11)', () => {
  let tempRoot: string
  let isolatedRoot: string
  let credentialStore: BotProviderCredentialStore
  let providerStore: BotProviderStore

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-store-'))
    isolatedRoot = join(tempRoot, 'isolated-claude-homes')
    setSecretStore(createMockSecretStore())
    credentialStore = new BotProviderCredentialStore(tempRoot)
    providerStore = new BotProviderStore(tempRoot, credentialStore)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('keeps legacy and host_default bots on host default auth without provider override (A01)', async () => {
    const legacyBot = makeBot({ id: 'bot-legacy', execution: undefined })
    const resolved = await resolveBotExecutionContext({
      bot: legacyBot,
      runId: 'run-legacy-1',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    expect(resolved.context.authMode).toBe('host_default')
    expect(resolved.context.resolvedProviderId).toBeNull()
    expect(resolved.launchPlan).toBeNull()
  })

  it('isolates concurrent multi-Bot A/B providers, strips conflicting host OAuth vars, and leaves process.env untouched (A04, A07)', async () => {
    const provA = await providerStore.create({
      displayName: 'Org A API',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5'
    })
    const provB = await providerStore.create({
      displayName: 'Org B Proxy',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'http://127.0.0.1:4312',
      defaultModel: 'claude-haiku-4-5'
    })
    await providerStore.markVerified(provB.id, 'http://127.0.0.1:4312')

    const keyA = 'sk-ant-mock-bot-a-key-11111'
    const keyB = 'sk-ant-mock-bot-b-key-22222'
    await credentialStore.save({
      providerId: provA.id,
      credentialRef: provA.credentialRef,
      executionHostId: 'local',
      apiKey: keyA
    })
    await credentialStore.save({
      providerId: provB.id,
      credentialRef: provB.credentialRef,
      executionHostId: 'local',
      apiKey: keyB
    })

    const botA = makeBot({
      id: 'bot-a',
      execution: { authMode: 'provider', providerId: provA.id, modelOverride: 'claude-opus-4-1' }
    })
    const botB = makeBot({
      id: 'bot-b',
      execution: { authMode: 'provider', providerId: provB.id }
    })

    const processEnvBefore = { ...process.env }

    const resolvedA = await resolveBotExecutionContext({
      bot: botA,
      runId: 'run-a',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    const resolvedB = await resolveBotExecutionContext({
      bot: botB,
      runId: 'run-b',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })

    expect(Object.isFrozen(resolvedA.context)).toBe(true)
    expect(Object.isFrozen(resolvedB.context)).toBe(true)
    expect(resolvedA.context.effectiveModel).toBe('claude-opus-4-1')
    expect(resolvedB.context.effectiveModel).toBe('claude-haiku-4-5')

    const contaminatedHostEnv: Record<string, string> = {
      PATH: '/usr/bin:/bin',
      HOME: '/Users/example',
      CLAUDE_CODE_OAUTH_TOKEN: 'oauth-subscription-token',
      ANTHROPIC_AUTH_TOKEN: 'host-auth-token',
      ANTHROPIC_API_KEY: 'host-unrelated-api-key',
      ANTHROPIC_BASE_URL: 'https://host-proxy.invalid',
      ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer host-leak',
      AWS_BEARER_TOKEN_BEDROCK: 'bedrock-leak',
      CLAUDE_CONFIG_DIR: '/Users/example/.claude',
      ORCA_CLAUDE_PROFILE_POINTER: '/tmp/orca-pointer'
    }

    await ensureBotProviderIsolatedConfigDir(resolvedA.launchPlan!.isolatedConfigDir)
    await ensureBotProviderIsolatedConfigDir(resolvedB.launchPlan!.isolatedConfigDir)
    const envA = applyBotProviderLaunchEnv(contaminatedHostEnv, resolvedA.launchPlan!, {
      platform: 'darwin'
    })
    const envB = applyBotProviderLaunchEnv(contaminatedHostEnv, resolvedB.launchPlan!, {
      platform: 'darwin'
    })

    // Conflicting auth variables stripped, only this bot's credentials injected
    expect(envA.ANTHROPIC_API_KEY).toBe(keyA)
    expect(envA.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(envA.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined()
    expect(envA.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(envA.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()
    expect(envA.AWS_BEARER_TOKEN_BEDROCK).toBeUndefined()
    expect(envA.ORCA_CLAUDE_PROFILE_POINTER).toBeUndefined()
    expect(envA.CLAUDE_CONFIG_DIR).not.toBe('/Users/example/.claude')
    expect(existsSync(envA.CLAUDE_CONFIG_DIR)).toBe(true)

    expect(envB.ANTHROPIC_API_KEY).toBe(keyB)
    expect(envB.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:4312')
    expect(envB.CLAUDE_CONFIG_DIR).not.toBe(envA.CLAUDE_CONFIG_DIR)

    // Caller env and global process.env untouched (A07)
    expect(contaminatedHostEnv.CLAUDE_CODE_OAUTH_TOKEN).toBe('oauth-subscription-token')
    expect(contaminatedHostEnv.ANTHROPIC_API_KEY).toBe('host-unrelated-api-key')
    expect(process.env).toEqual(processEnvBefore)

    // Non-sensitive store file never contains secrets (A09)
    const providerFileText = readFileSync(join(tempRoot, 'bot-providers.json'), 'utf8')
    expect(providerFileText).not.toContain(keyA)
    expect(providerFileText).not.toContain(keyB)
  })

  it('strips conflicting auth env vars case-insensitively on Windows', async () => {
    const prov = await providerStore.create({
      displayName: 'Win Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentialStore.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-win-key'
    })
    const resolved = await resolveBotExecutionContext({
      bot: makeBot({ execution: { authMode: 'provider', providerId: prov.id } }),
      runId: 'run-win',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    const winEnv = applyBotProviderLaunchEnv(
      {
        Path: 'C:\\Windows\\System32',
        anthropic_api_key: 'stale-lower-key',
        Claude_Code_Oauth_Token: 'stale-mixed-oauth',
        anthropic_base_url: 'https://stale.example.com',
        Claude_Code_Entrypoint: 'orca',
        claude_code_use_anthropic_aws: '1',
        Claude_Code_Use_Anthropic_Google_Cloud: '1',
        claude_code_use_mantle: '1',
        anthropic_foundry_api_key: 'stale-foundry-key',
        Claude_Code_Api_Key_Helper: '/usr/bin/leak-helper',
        anthropic_aws_api_key: 'stale-aws-key',
        anthropic_bedrock_mantle_base_url: 'https://mantle.invalid',
        claude_code_oauth_refresh_token: 'stale-refresh',
        claude_code_use_gateway: '1',
        anthropic_custom_headers: 'x-host-header: leak'
      },
      resolved.launchPlan!,
      { platform: 'win32' }
    )
    expect(winEnv.anthropic_api_key).toBeUndefined()
    expect(winEnv.Claude_Code_Oauth_Token).toBeUndefined()
    expect(winEnv.anthropic_base_url).toBeUndefined()
    expect(winEnv.Claude_Code_Entrypoint).toBeUndefined()
    expect(winEnv.claude_code_use_anthropic_aws).toBeUndefined()
    expect(winEnv.Claude_Code_Use_Anthropic_Google_Cloud).toBeUndefined()
    expect(winEnv.claude_code_use_mantle).toBeUndefined()
    expect(winEnv.anthropic_foundry_api_key).toBeUndefined()
    expect(winEnv.Claude_Code_Api_Key_Helper).toBeUndefined()
    expect(winEnv.anthropic_aws_api_key).toBeUndefined()
    expect(winEnv.anthropic_bedrock_mantle_base_url).toBeUndefined()
    expect(winEnv.claude_code_oauth_refresh_token).toBeUndefined()
    expect(winEnv.claude_code_use_gateway).toBeUndefined()
    expect(winEnv.anthropic_custom_headers).toBeUndefined()
    expect(winEnv.ANTHROPIC_API_KEY).toBe('sk-ant-mock-win-key')
  })

  it('fails closed in provider mode when config or credential is missing (never falls back to host subscription) (A08, A09)', async () => {
    const missingIdBot = makeBot({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests runtime fail-closed behavior for unvalidated legacy/corrupted execution records missing providerId.
      execution: { authMode: 'provider' } as unknown as Bot['execution']
    })
    await expect(
      resolveBotExecutionContext({
        bot: missingIdBot,
        runId: 'run-fail-1',
        executionHostId: 'local',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
    ).rejects.toThrowError(BotProviderError)

    const prov = await providerStore.create({
      displayName: 'Unbound Key Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    const missingKeyBot = makeBot({
      execution: { authMode: 'provider', providerId: prov.id }
    })

    try {
      await resolveBotExecutionContext({
        bot: missingKeyBot,
        runId: 'run-fail-2',
        executionHostId: 'local',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
      expect.unreachable('should have thrown missing_credential')
    } catch (error) {
      expect(error).toBeInstanceOf(BotProviderError)
      if (error instanceof BotProviderError) {
        expect(error.code).toBe('missing_credential')
      }
    }

    // Remote host missing credential mapping fails with remote_credential_missing even if local has a key (A08)
    await credentialStore.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-local-only'
    })
    try {
      await resolveBotExecutionContext({
        bot: missingKeyBot,
        runId: 'run-remote-fail',
        executionHostId: 'ssh:gpu-host-1',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
      expect.unreachable('should have thrown remote_credential_missing')
    } catch (error) {
      expect(error).toBeInstanceOf(BotProviderError)
      if (error instanceof BotProviderError) {
        expect(error.code).toBe('remote_credential_missing')
        expect(error.executionHostId).toBe('ssh:gpu-host-1')
      }
    }

    // Offline host fails explicitly with host_offline (A08)
    try {
      await resolveBotExecutionContext({
        bot: missingKeyBot,
        runId: 'run-offline-fail',
        executionHostId: 'ssh:gpu-host-1',
        hostOnline: false,
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
      expect.unreachable('should have thrown host_offline')
    } catch (error) {
      expect(error).toBeInstanceOf(BotProviderError)
      if (error instanceof BotProviderError) {
        expect(error.code).toBe('host_offline')
      }
    }
  })

  it('refuses deleting a provider still referenced by bots and invalidates verification on baseUrl change (A06, A11)', async () => {
    const prov = await providerStore.create({
      displayName: 'Shared Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com'
    })
    const verified = await providerStore.markVerified(prov.id, 'https://api.anthropic.com')
    expect(verified.verifiedBaseUrl).toBe('https://api.anthropic.com')

    // Changing baseUrl bumps configVersion and invalidates verifiedBaseUrl
    const updated = await providerStore.update(prov.id, { baseUrl: 'https://proxy.example.com' })
    expect(updated.configVersion).toBe(verified.configVersion + 1)
    expect(updated.verifiedBaseUrl).toBeUndefined()

    const botUsingIt = makeBot({
      id: 'bot-bound-1',
      execution: { authMode: 'provider', providerId: prov.id }
    })

    // Deleting while referenced throws provider_in_use with bot IDs
    try {
      await providerStore.delete(prov.id, { bots: [botUsingIt] })
      expect.unreachable('should have thrown provider_in_use')
    } catch (error) {
      expect(error).toBeInstanceOf(BotProviderError)
      if (error instanceof BotProviderError) {
        expect(error.code).toBe('provider_in_use')
        expect(error.referencedByBotIds).toEqual(['bot-bound-1'])
      }
    }

    // Once no bot references it, delete succeeds
    await providerStore.delete(prov.id, { bots: [] })
    expect(await providerStore.get(prov.id)).toBeNull()
  })

  it('rejects launching unverified custom baseUrl endpoints while exempting the default official Anthropic endpoint (H5)', async () => {
    const customProv = await providerStore.create({
      displayName: 'Unverified Proxy',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://proxy.example.com/v1'
    })
    await credentialStore.save({
      providerId: customProv.id,
      credentialRef: customProv.credentialRef,
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-custom-endpoint-key'
    })
    const customBot = makeBot({
      id: 'bot-h5-custom',
      execution: { authMode: 'provider', providerId: customProv.id }
    })

    // Unverified custom baseUrl must fail closed before launching Claude CLI
    await expect(
      resolveBotExecutionContext({
        bot: customBot,
        runId: 'run-h5-unverified',
        executionHostId: 'local',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
    ).rejects.toMatchObject({ code: 'unverified_base_url' })

    // After connection test marks verifiedBaseUrl matching normalized URL, launch succeeds
    await providerStore.markVerified(customProv.id, 'https://proxy.example.com')
    const verifiedRun = await resolveBotExecutionContext({
      bot: customBot,
      runId: 'run-h5-verified',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    expect(verifiedRun.context.baseUrl).toBe('https://proxy.example.com')

    // Changing baseUrl invalidates verification and blocks launch again
    await providerStore.update(customProv.id, { baseUrl: 'https://other-proxy.example.com' })
    await expect(
      resolveBotExecutionContext({
        bot: customBot,
        runId: 'run-h5-changed',
        executionHostId: 'local',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
    ).rejects.toMatchObject({ code: 'unverified_base_url' })

    // Default official endpoint (omitted or https://api.anthropic.com) is exempt without verifiedBaseUrl
    const officialProv = await providerStore.create({
      displayName: 'Official Default',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentialStore.save({
      providerId: officialProv.id,
      credentialRef: officialProv.credentialRef,
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-official-key'
    })
    const officialRun = await resolveBotExecutionContext({
      bot: makeBot({
        id: 'bot-h5-official',
        execution: { authMode: 'provider', providerId: officialProv.id }
      }),
      runId: 'run-h5-official',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    expect(officialRun.context.baseUrl).toBe('https://api.anthropic.com')
  })

  it('fails closed and leaves bot-providers.json untouched on invalid JSON, wrong version, or invalid record schema (R4)', async () => {
    const storePath = botProvidersFilePath(tempRoot)
    const cases = [
      '{ not valid json',
      JSON.stringify({ version: 2, providers: [] }),
      JSON.stringify({
        version: 1,
        providers: [
          {
            id: 'prov-good',
            displayName: 'Good Provider',
            adapter: 'claude',
            protocol: 'anthropic-messages',
            credentialRef: 'cred_good',
            configVersion: 1,
            createdAt: 1700000000000,
            updatedAt: 1700000000000
          },
          {
            id: 'prov-broken',
            displayName: 'Broken Provider',
            adapter: 'claude',
            protocol: 'anthropic-messages'
            // missing credentialRef & timestamps
          }
        ]
      })
    ]

    for (const raw of cases) {
      writeFileSync(storePath, raw, 'utf8')
      await expect(providerStore.list()).rejects.toThrowError(BotProviderError)
      await expect(
        providerStore.create({
          displayName: 'Should Not Overwrite',
          adapter: 'claude',
          protocol: 'anthropic-messages'
        })
      ).rejects.toThrowError(BotProviderError)
      expect(readFileSync(storePath, 'utf8')).toBe(raw)
    }
  })

  it('refuses to launch or start a bot marked with invalid execution config without falling back to host_default (R5)', async () => {
    const invalidBot = makeBot({
      id: 'bot-invalid-exec',
      name: 'Needs Repair Bot',
      execution: {
        authMode: 'provider_invalid',
        reason: 'Malformed persisted execution config'
      }
    })

    await expect(
      resolveBotExecutionContext({
        bot: invalidBot,
        runId: 'run-r5-invalid',
        executionHostId: 'local',
        providerStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
    ).rejects.toMatchObject({ code: 'missing_provider_config' })

    await expect(resolveBotStartOptions(() => ({}), invalidBot, false)).rejects.toMatchObject({
      code: 'missing_provider_config'
    })
  })

  it('strips CLAUDE_CODE_USE_*, CLAUDE_CODE_SKIP_*, ANTHROPIC_* prefixes and host AWS/GCP cloud credentials on POSIX and Windows while keeping enterprise HTTPS_PROXY (M5)', async () => {
    const prov = await providerStore.create({
      displayName: 'M5 Prefix Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    const fakeKey = 'sk-ant-mock-m5-prefix-key'
    await credentialStore.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      executionHostId: 'local',
      apiKey: fakeKey
    })
    const resolved = await resolveBotExecutionContext({
      bot: makeBot({ execution: { authMode: 'provider', providerId: prov.id } }),
      runId: 'run-m5',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })

    const posixEnv = applyBotProviderLaunchEnv(
      {
        PATH: '/usr/bin',
        HTTPS_PROXY: 'https://corp-proxy.internal:8443',
        HTTP_PROXY: 'http://corp-proxy.internal:8080',
        NO_PROXY: 'localhost,127.0.0.1',
        CLAUDE_CODE_USE_FUTURE_BACKEND: '1',
        CLAUDE_CODE_SKIP_FUTURE_AUTH: '1',
        ANTHROPIC_FUTURE_TOKEN: 'future-leak',
        ANTHROPIC_CUSTOM_HEADERS: 'x-corp: value',
        AWS_ACCESS_KEY_ID: 'AKIATESTHOST',
        AWS_SECRET_ACCESS_KEY: 'secret-host-aws',
        AWS_SESSION_TOKEN: 'session-host-aws',
        AWS_PROFILE: 'corp-admin',
        GOOGLE_APPLICATION_CREDENTIALS: '/etc/gcp/adc.json'
      },
      resolved.launchPlan!,
      { platform: 'darwin' }
    )
    expect(posixEnv.CLAUDE_CODE_USE_FUTURE_BACKEND).toBeUndefined()
    expect(posixEnv.CLAUDE_CODE_SKIP_FUTURE_AUTH).toBeUndefined()
    expect(posixEnv.ANTHROPIC_FUTURE_TOKEN).toBeUndefined()
    expect(posixEnv.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined()
    expect(posixEnv.AWS_ACCESS_KEY_ID).toBeUndefined()
    expect(posixEnv.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(posixEnv.AWS_SESSION_TOKEN).toBeUndefined()
    expect(posixEnv.AWS_PROFILE).toBeUndefined()
    expect(posixEnv.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(posixEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
    expect(posixEnv.ANTHROPIC_BASE_URL).toBe('https://api.anthropic.com')
    expect(posixEnv.HTTPS_PROXY).toBe('https://corp-proxy.internal:8443')
    expect(posixEnv.HTTP_PROXY).toBe('http://corp-proxy.internal:8080')
    expect(posixEnv.NO_PROXY).toBe('localhost,127.0.0.1')

    const winEnv = applyBotProviderLaunchEnv(
      {
        Path: 'C:\\Windows\\System32',
        Claude_Code_Use_Future_Backend: '1',
        claude_code_skip_future_auth: '1',
        Anthropic_Future_Token: 'win-future-leak',
        Aws_Access_Key_Id: 'AKIAWINHOST',
        aws_secret_access_key: 'win-secret',
        Aws_Session_Token: 'win-session',
        aws_profile: 'win-profile',
        Google_Application_Credentials: 'C:\\gcp\\adc.json'
      },
      resolved.launchPlan!,
      { platform: 'win32' }
    )
    expect(winEnv.Claude_Code_Use_Future_Backend).toBeUndefined()
    expect(winEnv.claude_code_skip_future_auth).toBeUndefined()
    expect(winEnv.Anthropic_Future_Token).toBeUndefined()
    expect(winEnv.Aws_Access_Key_Id).toBeUndefined()
    expect(winEnv.aws_secret_access_key).toBeUndefined()
    expect(winEnv.Aws_Session_Token).toBeUndefined()
    expect(winEnv.aws_profile).toBeUndefined()
    expect(winEnv.Google_Application_Credentials).toBeUndefined()
    expect(winEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
  })

  it('strips inherited AWS_CONTAINER_AUTHORIZATION_TOKEN and AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE while keeping enterprise proxy pass-through', async () => {
    const prov = await providerStore.create({
      displayName: 'AWS Container Isolation Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    const fakeKey = 'sk-ant-mock-aws-container-key'
    await credentialStore.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      executionHostId: 'local',
      apiKey: fakeKey
    })
    const resolved = await resolveBotExecutionContext({
      bot: makeBot({ execution: { authMode: 'provider', providerId: prov.id } }),
      runId: 'run-aws-container',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })

    const posixEnv = applyBotProviderLaunchEnv(
      {
        PATH: '/usr/bin',
        HTTPS_PROXY: 'https://corp-proxy.internal:8443',
        HTTP_PROXY: 'http://corp-proxy.internal:8080',
        NO_PROXY: 'localhost,127.0.0.1',
        AWS_CONTAINER_AUTHORIZATION_TOKEN: 'ecs-host-secret-token',
        AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE: '/var/run/secrets/eks.amazonaws.com/token'
      },
      resolved.launchPlan!,
      { platform: 'darwin' }
    )
    expect(posixEnv.AWS_CONTAINER_AUTHORIZATION_TOKEN).toBeUndefined()
    expect(posixEnv.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE).toBeUndefined()
    expect(posixEnv.HTTPS_PROXY).toBe('https://corp-proxy.internal:8443')
    expect(posixEnv.HTTP_PROXY).toBe('http://corp-proxy.internal:8080')
    expect(posixEnv.NO_PROXY).toBe('localhost,127.0.0.1')
    expect(posixEnv.ANTHROPIC_API_KEY).toBe(fakeKey)

    const winEnv = applyBotProviderLaunchEnv(
      {
        Path: 'C:\\Windows\\System32',
        Aws_Container_Authorization_Token: 'win-ecs-secret',
        aws_container_authorization_token_file: 'C:\\secrets\\aws-token'
      },
      resolved.launchPlan!,
      { platform: 'win32' }
    )
    expect(winEnv.Aws_Container_Authorization_Token).toBeUndefined()
    expect(winEnv.aws_container_authorization_token_file).toBeUndefined()
    expect(winEnv.ANTHROPIC_API_KEY).toBe(fakeKey)
  })

  it('normalizes legacy verifiedBaseUrl with trailing /v1 on read, in toPublicView, and in resolveBotExecutionContext', async () => {
    const storePath = botProvidersFilePath(tempRoot)
    writeFileSync(
      storePath,
      `${JSON.stringify(
        {
          version: 1,
          providers: [
            {
              id: 'prov-legacy-v1',
              displayName: 'Legacy Proxy With V1',
              adapter: 'claude',
              protocol: 'anthropic-messages',
              baseUrl: 'https://proxy.example.com/v1',
              credentialRef: 'cred_legacy_v1',
              configVersion: 2,
              verifiedBaseUrl: 'https://proxy.example.com/v1',
              createdAt: 1700000000000,
              updatedAt: 1700000000000
            }
          ]
        },
        null,
        2
      )}\n`,
      'utf8'
    )
    await credentialStore.save({
      providerId: 'prov-legacy-v1',
      credentialRef: 'cred_legacy_v1',
      executionHostId: 'local',
      apiKey: 'sk-ant-mock-legacy-v1-key'
    })

    const loaded = await providerStore.get('prov-legacy-v1')
    expect(loaded).not.toBeNull()
    expect(loaded?.baseUrl).toBe('https://proxy.example.com')
    expect(loaded?.verifiedBaseUrl).toBe('https://proxy.example.com')

    const publicViews = await providerStore.listPublic('local')
    expect(publicViews).toHaveLength(1)
    expect(publicViews[0]?.needsReverification).toBe(false)

    // Unparsed in-memory records with raw /v1 URLs must also compare normalized values
    const rawUnparsedProvider = {
      ...loaded!,
      baseUrl: 'https://proxy.example.com/v1',
      verifiedBaseUrl: 'https://proxy.example.com/v1'
    }
    const rawPublicView = await providerStore.toPublicView(rawUnparsedProvider, 'local')
    expect(rawPublicView.needsReverification).toBe(false)

    const bot = makeBot({
      id: 'bot-legacy-v1',
      execution: { authMode: 'provider', providerId: 'prov-legacy-v1' }
    })
    const resolved = await resolveBotExecutionContext({
      bot,
      runId: 'run-legacy-v1',
      executionHostId: 'local',
      providerStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    expect(resolved.context.baseUrl).toBe('https://proxy.example.com')

    const resolvedFromRaw = await resolveBotExecutionContext({
      bot,
      runId: 'run-legacy-v1-raw',
      executionHostId: 'local',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotProviderStore stub returning an unparsed record to test resolver normalization directly.
      providerStore: {
        get: async () => rawUnparsedProvider
      } as unknown as BotProviderStore,
      credentialStore,
      isolatedConfigRoot: isolatedRoot
    })
    expect(resolvedFromRaw.context.baseUrl).toBe('https://proxy.example.com')

    // Mismatched verifiedBaseUrl still requires reverification and fails closed
    const mismatchedView = await providerStore.toPublicView(
      { ...rawUnparsedProvider, verifiedBaseUrl: 'https://other-proxy.example.com/v1' },
      'local'
    )
    expect(mismatchedView.needsReverification).toBe(true)
    await expect(
      resolveBotExecutionContext({
        bot,
        runId: 'run-legacy-v1-mismatch',
        executionHostId: 'local',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal BotProviderStore stub returning a mismatched verifiedBaseUrl record.
        providerStore: {
          get: async () => ({
            ...rawUnparsedProvider,
            verifiedBaseUrl: 'https://other-proxy.example.com/v1'
          })
        } as unknown as BotProviderStore,
        credentialStore,
        isolatedConfigRoot: isolatedRoot
      })
    ).rejects.toMatchObject({ code: 'unverified_base_url' })
  })
})
