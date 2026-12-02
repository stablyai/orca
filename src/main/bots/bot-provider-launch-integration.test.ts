import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { BotPackageV1Schema, planBotFromPackage } from '../../shared/bots/bot-package'
import { BotProviderError } from '../../shared/bots/bot-provider-errors'
import { BOT_SHARED_SETUP_FILE } from '../../shared/bots/bot-shared-from'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '../../shared/secure-storage/secret-store'
import { localBotHomeFilesystem } from './bot-home'
import { BotProviderCredentialStore } from './bot-provider-credentials'
import { BotProviderStore } from './bot-provider-store'
import {
  createBotProviderSessionResolver,
  type WorkerBotLineageLookup
} from './bot-provider-session-binding'
import { botPackageFor } from './sharing/bot-package-export'
import { createBotFromShare } from './sharing/bot-share-create'
import type { BotRecipientContent } from './sharing/bot-share-recipient'
import { botStartOptions } from './bot-start-options'
import {
  composeStructuredLaunch,
  structuredAgentLaunchSources
} from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { CODEX_STRUCTURED_AGENT } from '../codex/structured/launch/codex-structured-agent-definition'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentAdapterContext } from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'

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

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: overrides.id ?? 'bot-1',
    name: overrides.name ?? 'Provider Bot',
    hostId: 'local',
    folder: overrides.folder ?? 'provider-bot',
    folderWorkspaceId: overrides.folderWorkspaceId ?? 'fw-bot-1',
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

describe('Bot provider session binding, Worker inheritance & export safety (A01, A05, A09)', () => {
  let tempRoot: string
  let credentials: BotProviderCredentialStore
  let providers: BotProviderStore

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'orca-bot-provider-binding-'))
    setSecretStore(createMockSecretStore())
    credentials = new BotProviderCredentialStore(tempRoot)
    providers = new BotProviderStore(tempRoot, credentials)
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('returns null for ordinary Claude sessions and host_default bots (A01)', async () => {
    const defaultBot = makeBot({ id: 'bot-default', folderWorkspaceId: 'fw-default' })
    const resolver = createBotProviderSessionResolver({
      getBots: () => [defaultBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })

    // Ordinary workspace session (not a bot, not a bot worker)
    expect(
      await resolver({
        sessionId: 'sess-normal-1',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: 'repo-1::/tmp/worktree-1' }
      })
    ).toBeNull()

    // Legacy/host_default bot session
    expect(
      await resolver({
        sessionId: 'sess-bot-default',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-default') }
      })
    ).toBeNull()
  })

  it('inherits Bot provider binding across Bot Home, automation/retry/resume, and nested/follow-up Workers (A05)', async () => {
    const prov = await providers.create({
      displayName: 'Team Claude API',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      defaultModel: 'claude-sonnet-4-5'
    })
    const secret = 'sk-ant-mock-worker-inherit-key'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: secret
    })

    const bot = makeBot({
      id: 'bot-alpha',
      folderWorkspaceId: 'fw-alpha',
      execution: { authMode: 'provider', providerId: prov.id, modelOverride: 'claude-opus-4-1' }
    })

    const workerLookup: WorkerBotLineageLookup = {
      resolveWorkerLineage: (sessionId) => {
        if (sessionId === 'worker-sess-1' || sessionId === 'worker-followup-sess-2') {
          return { status: 'resolved', creatorSessionId: 'bot-home-sess-1' }
        }
        return { status: 'not_worker' }
      },
      getSessionWorkspaceId: (sessionId) =>
        sessionId === 'bot-home-sess-1' ? folderWorkspaceKey('fw-alpha') : null
    }

    const resolver = createBotProviderSessionResolver({
      getBots: () => [bot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: workerLookup
    })

    // 1. Direct Bot Home / Automation / Retry / Resume session
    const directPlan = await resolver({
      sessionId: 'bot-automation-sess-1',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-alpha') }
    })
    expect(directPlan).not.toBeNull()
    expect(directPlan!.context.botId).toBe('bot-alpha')
    expect(directPlan!.context.resolvedProviderId).toBe(prov.id)
    expect(directPlan!.effectiveModel).toBe('claude-opus-4-1')
    expect(directPlan!.envToInject.ANTHROPIC_API_KEY).toBe(secret)

    // 2. Worker session in a separate git worktree inherits initiating Bot's provider
    const workerPlan = await resolver({
      sessionId: 'worker-sess-1',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: 'repo::/tmp/worker-wt-1' }
    })
    expect(workerPlan).not.toBeNull()
    expect(workerPlan!.context.botId).toBe('bot-alpha')
    expect(workerPlan!.context.inheritedFromBotId).toBe('bot-alpha')
    expect(workerPlan!.context.resolvedProviderId).toBe(prov.id)
    expect(workerPlan!.envToInject.ANTHROPIC_API_KEY).toBe(secret)

    // 3. Follow-up / retried worker session continues to inherit the same Bot provider
    const followUpPlan = await resolver({
      sessionId: 'worker-followup-sess-2',
      provider: 'claude',
      location: { executionHostId: 'local', workspaceId: 'repo::/tmp/worker-wt-2' }
    })
    expect(followUpPlan).not.toBeNull()
    expect(followUpPlan!.context.inheritedFromBotId).toBe('bot-alpha')
    expect(followUpPlan!.context.resolvedProviderId).toBe(prov.id)
  })

  it('applies Bot modelOverride and Provider defaultModel precedence in botStartOptions', () => {
    const botWithOverride = makeBot({
      launch: { model: 'claude-haiku-4-5' },
      execution: { authMode: 'provider', providerId: 'prov-1', modelOverride: 'claude-opus-4-1' }
    })
    const opts = botStartOptions(() => ({}), botWithOverride, false, {
      providerDefaultModel: 'claude-sonnet-4-5'
    })
    expect(opts.model).toBe('claude-opus-4-1')

    const botWithProviderDefault = makeBot({
      execution: { authMode: 'provider', providerId: 'prov-1' }
    })
    const optsDefault = botStartOptions(() => ({}), botWithProviderDefault, true, {
      providerDefaultModel: 'claude-sonnet-4-5'
    })
    expect(optsDefault.model).toBe('claude-sonnet-4-5')
  })

  it('excludes secrets and credential refs from Bot share export and flags providerBindingRequired (A09)', async () => {
    const prov = await providers.create({
      displayName: 'Private Org API',
      adapter: 'claude',
      protocol: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com'
    })
    const secret = 'sk-ant-mock-never-export-this'
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: secret
    })

    const bot = makeBot({
      execution: { authMode: 'provider', providerId: prov.id, modelOverride: 'claude-sonnet-4-5' }
    })

    const pkg = botPackageFor(
      bot,
      {
        soul: '# Code reviewer',
        purpose: 'Code reviewer bot',
        avatar: undefined,
        avatarImage: null,
        connectors: [],
        skills: [],
        tools: [],
        schedules: [],
        eventSuggestions: [],
        memory: [],
        leftOut: []
      },
      {}
    )

    const serialized = JSON.stringify(pkg)
    expect(serialized).not.toContain(secret)
    expect(serialized).not.toContain(prov.credentialRef)
    expect(serialized).not.toContain(prov.id)
    expect(pkg.providerBindingRequired).toBe(true)
  })

  it('propagates providerBindingRequired through planBotFromPackage, sharedSetup, and createBotFromShare, and refuses launching until bound (H4)', async () => {
    const pkg = BotPackageV1Schema.parse({
      schemaVersion: 1,
      name: 'Shared Provider Bot',
      purpose: 'Reviews PRs',
      agentHint: 'claude',
      skills: [],
      tools: [],
      connectors: [],
      schedules: [],
      eventSuggestions: [],
      memory: [],
      providerBindingRequired: true
    })

    const plan = planBotFromPackage(pkg, [], { agent: 'claude', toolIds: [] })
    expect(plan.providerBindingRequired).toBe(true)

    const recipient: BotRecipientContent = {
      kind: 'recipient',
      source: {
        shareId: 'share-h4',
        packageId: 'pkg-h4',
        versionId: 'ver-h4',
        archiveSha256: '',
        packageDigest: '',
        publisher: 'Alice',
        publishedAt: '2026-12-01T00:00:00.000Z'
      },
      bot: pkg,
      files: [],
      avatarBase64: null,
      notIncluded: [],
      flags: [],
      reviewDigest: ''
    }

    const botsRoot = join(tempRoot, 'bots-home')
    let createdBot: Bot | null = null
    const made = await createBotFromShare(
      {
        bots: {
          create: async (params, origin) => {
            createdBot = makeBot({
              id: 'bot-imported-h4',
              name: params.name,
              folder: 'shared-provider-bot',
              folderWorkspaceId: 'fw-imported-h4',
              agent: params.agent ?? 'claude',
              ...origin
            })
            return createdBot
          },
          delete: vi.fn(),
          setAvatarImage: vi.fn()
        },
        filesystem: localBotHomeFilesystem,
        botsRoot: () => botsRoot,
        createPausedSchedule: vi.fn(),
        reviewed: async () => recipient
      },
      {
        name: 'Shared Provider Bot',
        agent: 'claude',
        fromShare: { reviewId: 'rev-h4', toolIds: [] }
      }
    )

    expect(made.execution).toEqual({ authMode: 'provider_binding_required' })

    const setupFile: unknown = JSON.parse(
      readFileSync(
        join(botsRoot, 'shared-provider-bot', ...BOT_SHARED_SETUP_FILE.split('/')),
        'utf8'
      )
    )
    expect(setupFile).toMatchObject({ providerBindingRequired: true })

    // Must fail closed before binding a provider on this device (never run as host_default).
    const resolver = createBotProviderSessionResolver({
      getBots: () => [made],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles')
    })

    await expect(
      resolver({
        sessionId: 'sess-imported-h4',
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId: folderWorkspaceKey('fw-imported-h4') }
      })
    ).rejects.toThrowError(BotProviderError)
  })

  it('rejects non-Claude adapters (e.g. Codex) via composeStructuredLaunch when bot or parent bot is bound to a Claude provider (R2)', async () => {
    const prov = await providers.create({
      displayName: 'Claude Only Provider',
      adapter: 'claude',
      protocol: 'anthropic-messages'
    })
    await credentials.save({
      providerId: prov.id,
      credentialRef: prov.credentialRef,
      apiKey: 'sk-ant-mock-r2-key'
    })

    const switchedBot = makeBot({
      id: 'bot-r2-switched',
      folderWorkspaceId: 'fw-r2-switched',
      agent: 'codex',
      execution: { authMode: 'provider', providerId: prov.id }
    })
    const claudeBot = makeBot({
      id: 'bot-r2-claude',
      folderWorkspaceId: 'fw-r2-claude',
      agent: 'claude',
      execution: { authMode: 'provider', providerId: prov.id }
    })

    const workerLookup: WorkerBotLineageLookup = {
      resolveWorkerLineage: (sessionId) =>
        sessionId === 'sess-codex-worker'
          ? { status: 'resolved', creatorSessionId: 'sess-claude-bot-home' }
          : { status: 'not_worker' },
      getSessionWorkspaceId: (sessionId) =>
        sessionId === 'sess-claude-bot-home' ? folderWorkspaceKey('fw-r2-claude') : null
    }

    const resolveBotProviderLaunch = createBotProviderSessionResolver({
      getBots: () => [switchedBot, claudeBot],
      providerStore: providers,
      credentialStore: credentials,
      isolatedConfigRoot: join(tempRoot, 'profiles'),
      workerLineage: workerLookup
    })

    const records = new Map<string, AgentSessionRecord>()
    const makeCodexRecord = (sessionId: string, workspaceId: string): AgentSessionRecord =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Codex session record fields checked by composeStructuredLaunch.
      ({
        schemaVersion: 2,
        sessionId,
        provider: 'codex',
        providerHandleChain: [],
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId,
          workspaceKind: 'folder'
        },
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, join(tempRoot, 'codex-home'))
      }) as unknown as AgentSessionRecord

    records.set(
      'sess-codex-switched',
      makeCodexRecord('sess-codex-switched', folderWorkspaceKey('fw-r2-switched'))
    )
    records.set('sess-codex-worker', makeCodexRecord('sess-codex-worker', 'repo::/tmp/wt-codex'))
    records.set('sess-codex-normal', makeCodexRecord('sess-codex-normal', 'repo::/tmp/wt-normal'))

    const context = {
      deps: {
        resolveWorkspacePath: async () => tempRoot,
        resolveBotProviderLaunch
      },
      store: {
        selectWritableRecord: (id: string) =>
          records.has(id)
            ? { kind: 'writable' as const, record: records.get(id)! }
            : { kind: 'missing' as const },
        requireWritableRecord: (id: string) => records.get(id)!,
        pinLaunchDirectory: async () => {}
      },
      environment: {
        resolveBaseEnvironment: async () => ({ PATH: '/usr/bin' }),
        resolveAgentEnvironment: async () => ({ PATH: '/usr/bin' }),
        refreshAfterMissingProgram: async () => {}
      }
    }
    const sources = structuredAgentLaunchSources(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the subset of adapter context consumed by structuredAgentLaunchSources.
      context as unknown as Pick<StructuredAgentAdapterContext, 'deps' | 'store' | 'environment'>
    )

    const part = vi.fn(async () => ({
      launch: { command: 'codex' },
      env: { PATH: '/usr/bin' },
      inheritedEnvToDelete: []
    }))
    const resolveLaunch = composeStructuredLaunch(CODEX_STRUCTURED_AGENT, sources, part)

    // 1. Direct Bot switched to Codex with Claude provider binding must fail closed with incompatible_provider_adapter
    await expect(
      resolveLaunch({
        identity: {
          sessionId: 'sess-codex-switched',
          hostId: 'local',
          agent: 'codex',
          workspaceId: folderWorkspaceKey('fw-r2-switched'),
          providerHandle: null
        },
        spawnToken: 'tok-1'
      })
    ).rejects.toMatchObject({ code: 'incompatible_provider_adapter' })
    expect(part).not.toHaveBeenCalled()

    // 2. Non-Claude (Codex) Worker spawned by a Claude provider-bound Bot must also fail closed
    await expect(
      resolveLaunch({
        identity: {
          sessionId: 'sess-codex-worker',
          hostId: 'local',
          agent: 'codex',
          workspaceId: 'repo::/tmp/wt-codex',
          providerHandle: null
        },
        spawnToken: 'tok-2'
      })
    ).rejects.toMatchObject({ code: 'incompatible_provider_adapter' })
    expect(part).not.toHaveBeenCalled()

    // 3. Ordinary Codex session unaffected
    await expect(
      resolveLaunch({
        identity: {
          sessionId: 'sess-codex-normal',
          hostId: 'local',
          agent: 'codex',
          workspaceId: 'repo::/tmp/wt-normal',
          providerHandle: null
        },
        spawnToken: 'tok-3'
      })
    ).resolves.toMatchObject({ command: 'codex' })
    expect(part).toHaveBeenCalledTimes(1)
  })
})
