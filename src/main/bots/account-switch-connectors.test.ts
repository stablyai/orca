import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ProfileCloudClient from '../orca-profiles/cloud-auth/profile-cloud-client'

const { mockExchange, mockRevoke } = vi.hoisted(() => ({
  mockExchange: vi.fn(),
  mockRevoke: vi.fn(async () => {})
}))

vi.mock('../orca-profiles/cloud-auth/profile-cloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileCloudClient>()),
  exchangeOrcaCloudAuthCode: mockExchange,
  revokeOrcaCloudSession: mockRevoke
}))

import {
  backfillBotLinkOwners,
  otherAccountOwner,
  stampBotLinkOwners
} from '../../shared/bot-link-owners'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { webhookRuleId } from '../../shared/connector-webhook-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { SIGNED_OUT } from '../connector-cloud/connector-cloud-request'
import { connectorBots } from '../connector-cloud/connector-places'
import { hostNeedsConnector } from '../connector-cloud/connector-connection-need'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { SharedBotHosts } from './shared-with-me/shared-bot-hosts'
import type { MineShare } from './shared-with-me/shared-bot-pairing'
import type { SharedBotsCloud } from './shared-with-me/shared-bots-cloud'
import { WebhookHostService } from '../webhooks/webhook-host-service'
import { webhookCloudCalls, type WebhookCloudCalls } from '../webhooks/webhook-cloud-routes'

const HOOK_A = 'wh_aaaaaaaaaaaaaaaa'
const HOOK_B = 'wh_bbbbbbbbbbbbbbbb'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.clearAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-cos',
    name: 'CoS',
    hostId: 'local',
    folder: 'cos',
    folderWorkspaceId: 'fw-cos',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [{ id: 'U1', name: 'Sam', source: 'slack', workspaceId: 'T1' }],
    slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' },
    slackApps: [{ appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' }],
    linear: {
      workspaceId: 'L1',
      workspaceName: 'Globex',
      ownerUserId: 'user-a',
      ownerEmail: 'jane@acme.com'
    },
    linearWorkspaces: [
      {
        workspaceId: 'L1',
        workspaceName: 'Globex',
        ownerUserId: 'user-a',
        ownerEmail: 'jane@acme.com'
      }
    ],
    github: { ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' },
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeAutomation(id: string, name: string, on: Automation['on']): Automation {
  return {
    id,
    name,
    prompt: 'run',
    precheck: null,
    agentId: 'claude',
    bot: { botId: 'bot-cos', runsIn: 'chat', resultsTo: 'chat' },
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: 'fw-cos',
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: '',
    dtstart: 1,
    enabled: true,
    nextRunAt: 1,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 0,
    on,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('connector ownership, legacy data, and backfill', () => {
  it('parses legacy links without ownerEmail and shows fallback vs saved email', () => {
    const legacy = BotSchema.parse({
      ...makeBot(),
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
      slackApps: [{ appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' }],
      linear: { workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' },
      linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' }],
      github: { ownerUserId: 'user-a' }
    })

    expect(otherAccountOwner(legacy.slack, 'user-b')).toEqual({ userId: 'user-a' })
    expect(otherAccountOwner(legacy.linear, 'user-b')).toEqual({ userId: 'user-a' })
    expect(otherAccountOwner(legacy.github, 'user-b')).toEqual({ userId: 'user-a' })
    expect(otherAccountOwner(legacy.slack, 'user-a')).toBeNull()
    expect(otherAccountOwner(legacy.slack, null)).toBeNull()

    const stamped = stampBotLinkOwners(
      makeBot({ slack: null, slackApps: [], linear: null, linearWorkspaces: [], github: null }),
      makeBot({
        slack: { appId: 'A1', teamId: 'T1' },
        slackApps: [{ appId: 'A1', teamId: 'T1' }],
        linear: { workspaceId: 'L1', workspaceName: 'Globex' },
        linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Globex' }],
        github: {}
      }),
      () => ({ userId: 'user-a', email: 'jane@acme.com' })
    )
    expect(otherAccountOwner(stamped.slack, 'user-b')).toEqual({
      userId: 'user-a',
      email: 'jane@acme.com'
    })
  })

  it('backfills owner email before a switch without touching another account’s links', () => {
    const bot = makeBot({
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
      slackApps: [
        { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
        { appId: 'A2', teamId: 'T2', ownerUserId: 'user-c', ownerEmail: 'carl@acme.com' }
      ],
      linear: { workspaceId: 'L1', workspaceName: 'Globex' },
      linearWorkspaces: [{ workspaceId: 'L1', workspaceName: 'Globex' }],
      github: { ownerUserId: 'user-a' }
    })

    const patch = backfillBotLinkOwners(bot, { userId: 'user-a', email: 'jane@acme.com' })
    expect(patch).not.toBeNull()
    expect(patch?.slackApps).toEqual([
      { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' },
      { appId: 'A2', teamId: 'T2', ownerUserId: 'user-c', ownerEmail: 'carl@acme.com' }
    ])
    expect(patch?.linearWorkspaces).toEqual([
      {
        workspaceId: 'L1',
        workspaceName: 'Globex',
        ownerUserId: 'user-a',
        ownerEmail: 'jane@acme.com'
      }
    ])
    expect(patch?.github).toEqual({ ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' })
    expect(
      backfillBotLinkOwners({ ...bot, ...patch }, { userId: 'user-a', email: 'jane@acme.com' })
    ).toBeNull()
  })
})

describe('B hello, trigger, and wantsConnection filtering', () => {
  it('omits A’s connectors and triggers while signed in as B and restores them on switching back to A', () => {
    const bot = makeBot()
    const automations: Automation[] = [
      makeAutomation('auto-slack', 'Slack rule', [
        { id: 't1', source: 'slack', event: 'mentioned' }
      ]),
      makeAutomation('auto-linear', 'Linear rule', [
        { id: 't2', source: 'linear', event: 'assigned' }
      ]),
      makeAutomation('auto-gh', 'GitHub rule', [
        { id: 't3', source: 'github', event: 'pr_opened' }
      ]),
      makeAutomation('auto-wh', 'Deploy hook', [
        { id: webhookRuleId(HOOK_A), source: 'webhook', event: 'call', rev: 1 }
      ])
    ]
    const store = { getBots: () => [bot] }
    const features = new Set(['slack.teams'])
    const ownsWebhookAs = (account: string) => (hookId: string) =>
      !(account === 'user-b' && hookId === HOOK_A)

    const bBots = connectorBots(store, true, ['999'], features, undefined, undefined, 'user-b')
    const bTriggers = connectorTriggers(automations, () => false, {
      bots: [bot],
      accountUserId: 'user-b',
      ownsWebhook: ownsWebhookAs('user-b')
    })
    expect(bBots[0]?.sharedAppWorkspaces).toEqual([])
    expect(bBots[0]?.members).toEqual([])
    expect(bTriggers).toEqual([])
    expect(hostNeedsConnector([bot], bTriggers, 'user-b')).toBe(false)

    const aBots = connectorBots(store, true, ['999'], features, undefined, undefined, 'user-a')
    const aTriggers = connectorTriggers(automations, () => false, {
      bots: [bot],
      accountUserId: 'user-a',
      ownsWebhook: ownsWebhookAs('user-a')
    })
    expect(aBots[0]?.sharedAppWorkspaces?.map((ws) => `${ws.source}:${ws.workspaceId}`)).toEqual([
      'slack:T1',
      'linear:L1',
      'github:999'
    ])
    expect(aBots[0]?.members).toEqual(['U1'])
    expect(aTriggers.map((t) => t.automationId)).toEqual([
      'auto-slack',
      'auto-linear',
      'auto-gh',
      'auto-wh'
    ])
    expect(hostNeedsConnector([bot], aTriggers, 'user-a')).toBe(true)
  })
})

describe('webhooks per-account ledger preservation', () => {
  it('keeps A’s webhooks as Other account while signed in as B and restores them on switching back to A', async () => {
    const dir = tempDir('orca-wh-switch-')
    let currentAccount: { userId: string; email?: string } = { userId: 'user-a' }
    const automations: Automation[] = [
      makeAutomation('auto-a', 'Deploy A', [
        { id: webhookRuleId(HOOK_A), source: 'webhook', event: 'call', rev: 1 }
      ]),
      makeAutomation('auto-b', 'Deploy B', [
        { id: webhookRuleId(HOOK_B), source: 'webhook', event: 'call', rev: 1 }
      ])
    ]
    const cloudHooksByAccount: Record<string, { hookId: string; automationId: string }[]> = {
      'user-a': [{ hookId: HOOK_A, automationId: 'auto-a' }],
      'user-b': []
    }
    const routes: WebhookCloudCalls = {
      ...webhookCloudCalls(() => null),
      list: vi.fn(async () => ({
        ok: true as const,
        value: {
          hooks: (cloudHooksByAccount[currentAccount.userId] ?? []).map((entry) => ({
            hookId: entry.hookId,
            botId: 'bot-cos',
            automationId: entry.automationId,
            state: 'live' as const,
            epoch: 1,
            url: `https://hooks.example/${entry.hookId}`,
            adapter: null,
            lastCall: null,
            pendingCalls: 0,
            keyGeneration: 1,
            previousKeyExpiresAt: null
          }))
        }
      })),
      get: vi.fn(async (hookId: string) => ({
        ok: true as const,
        value: {
          hookId,
          botId: 'bot-cos',
          automationId: hookId === HOOK_A ? 'auto-a' : 'auto-b',
          state: 'live' as const,
          epoch: 1,
          url: `https://hooks.example/${hookId}`,
          adapter: null,
          lastCall: null,
          pendingCalls: 0,
          keyGeneration: 1,
          previousKeyExpiresAt: null
        }
      }))
    }

    const service = new WebhookHostService({
      userDataPath: dir,
      account: () => currentAccount.userId,
      accountEmail: () => currentAccount.email,
      cloud: () => null,
      automations: {
        list: () => automations,
        runs: () => [],
        setTriggers: () => {},
        remove: () => {}
      },
      botFolder: () => null,
      botFolders: () => [],
      botExists: () => true,
      newerAgentBotIds: () => new Set(),
      bot: () => makeBot(),
      notifyOwner: () => {},
      runForEvent: async () => null,
      routes
    })

    // A registers HOOK_A before email is saved, then backfills email right before switch.
    await service.card(HOOK_A)
    service.backfillOwner({ userId: 'user-a', email: 'jane@acme.com' })

    // Switch to B: A's hook is preserved, blocked from mutation, and listed with A's owner info.
    currentAccount = { userId: 'user-b', email: 'bob@acme.com' }
    expect(service.ownsHook(HOOK_A)).toBe(false)
    expect(() => service.automationOf(HOOK_A)).toThrow('webhook_not_found')
    const listedAsB = await service.list('bot-cos')
    expect(listedAsB).toHaveLength(1)
    expect(listedAsB[0]).toMatchObject({
      hookId: HOOK_A,
      automationName: 'Deploy A',
      ownerUserId: 'user-a',
      ownerEmail: 'jane@acme.com'
    })

    // B saves its own hook (writes ledger to disk); A's hook is still preserved.
    cloudHooksByAccount['user-b'] = [{ hookId: HOOK_B, automationId: 'auto-b' }]
    await service.card(HOOK_B)

    // Switch back to A: A's hook is owned again and untouched; B's hook is now Other account.
    currentAccount = { userId: 'user-a', email: 'jane@acme.com' }
    expect(service.ownsHook(HOOK_A)).toBe(true)
    expect(service.ownsHook(HOOK_B)).toBe(false)
    const listedAsA = await service.list('bot-cos')
    expect(listedAsA.find((h) => h.hookId === HOOK_A)?.ownerUserId).toBeUndefined()
    expect(listedAsA.find((h) => h.hookId === HOOK_B)).toMatchObject({
      ownerUserId: 'user-b',
      ownerEmail: 'bob@acme.com'
    })
  })
})

describe('account switch goes through sign-out path for connectors and received shares', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exchange and revoke are mocked; nothing reads endpoints.
  const authConfig = {} as OrcaCloudAuthConfig
  const dummyCode = {
    code: 'auth-code',
    codeVerifier: 'verifier',
    nonce: 'nonce',
    redirectUri: 'http://127.0.0.1:1/cb',
    state: 'state'
  }

  function installMemorySealing(): void {
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(`sealed:${value}`),
      decryptString: (cipher) => cipher.toString().slice('sealed:'.length),
      describeProtectionGap: () => null,
      describeSealing: () => ({ kind: 'os-keychain' })
    })
  }

  function exchangeFor(userId: string, email: string) {
    return {
      accessToken: `access-${userId}`,
      refreshToken: `refresh-${userId}`,
      expiresAt: 4_000_000_000_000,
      organizations: [],
      capabilities: { flags: {}, refreshedAt: 1 },
      cloud: { userId, cloudProfileId: `cp-${userId}`, email, linkedAt: 1 }
    }
  }

  function shareFor(shareId: string, botName: string): MineShare {
    return {
      shareId,
      botId: `bot-${shareId}`,
      botName,
      ownerName: 'Teammate',
      hostOnline: true,
      state: 'ready',
      held: []
    }
  }

  async function runScenario(directSwitch: boolean) {
    installMemorySealing()
    const userDataPath = tempDir(`orca-switch-${directSwitch ? 'direct' : 'signout'}-`)
    const active = ensureActiveOrcaProfile(userDataPath)
    let signingOut = false
    const hookOrder: string[] = []
    let bot = makeBot({
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
      slackApps: [{ appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' }]
    })

    const sharesByAccount: Record<string, MineShare[]> = {
      'user-a': [shareFor('share-a', 'Ada')],
      'user-b': []
    }
    const currentAccount = (): string | null =>
      signingOut ? null : (account.getAuthStatus().cloud?.userId ?? null)

    const cloud: SharedBotsCloud = {
      mine: async () => {
        const acct = currentAccount()
        if (!acct) {
          return SIGNED_OUT
        }
        return { ok: true, value: { v: 1, shares: sharesByAccount[acct] ?? [] } }
      },
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }

    const sharedHosts = new SharedBotHosts({
      userDataPath,
      account: currentAccount,
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      activeProfileId: () => active.profile.id,
      hooks: {
        onBeforeAccountLeave: (leaving) => {
          hookOrder.push(`leave:${leaving.userId}`)
          const patch = backfillBotLinkOwners(bot, leaving)
          if (patch) {
            bot = { ...bot, ...patch }
          }
        },
        onBeforeSignOut: async () => {
          hookOrder.push('beforeSignOut')
          signingOut = true
          await sharedHosts.refresh()
        },
        onAfterSignOut: () => {
          hookOrder.push('afterSignOut')
          signingOut = false
        },
        onAuthMutation: () => {
          hookOrder.push('authMutation')
        },
        onSignedIn: () => {
          hookOrder.push('signedIn')
        }
      }
    })

    const signIn = async (userId: string, email: string) => {
      mockExchange.mockResolvedValueOnce(exchangeFor(userId, email))
      const result = await account.signInWithCode(authConfig, dummyCode)
      expect(result.status).toBe('connected')
      await sharedHosts.refresh()
    }

    // Sign in as A (has Slack/Linear/GitHub connectors and a received share).
    await signIn('user-a', 'jane@acme.com')
    expect(sharedHosts.listed().map((entry) => entry.shareId)).toEqual(['share-a'])

    // Move A -> B.
    if (!directSwitch) {
      await account.signOut()
    }
    await signIn('user-b', 'bob@acme.com')
    expect(sharedHosts.listed()).toEqual([])
    expect(bot.slack?.ownerEmail).toBe('jane@acme.com')
    expect(otherAccountOwner(bot.slack, 'user-b')).toEqual({
      userId: 'user-a',
      email: 'jane@acme.com'
    })

    // Move B -> A.
    if (!directSwitch) {
      await account.signOut()
    }
    await signIn('user-a', 'jane@acme.com')
    const finalShares = sharedHosts.listed().map((entry) => ({
      shareId: entry.shareId,
      botName: entry.botName,
      accepted: entry.acceptedAt !== undefined
    }))
    sharedHosts.stop()
    await sharedHosts.flushed()
    return { finalShares, bot, hookOrder }
  }

  it('allows switching with connectors and matches sign-out + sign-in for received shares across A -> B -> A', async () => {
    const direct = await runScenario(true)
    const explicit = await runScenario(false)

    expect(direct.finalShares).toEqual([{ shareId: 'share-a', botName: 'Ada', accepted: true }])
    expect(direct.finalShares).toEqual(explicit.finalShares)
    expect(direct.bot.slack).toEqual(explicit.bot.slack)
    expect(direct.hookOrder).toContain('leave:user-a')
    expect(direct.hookOrder).toContain('beforeSignOut')
    expect(direct.hookOrder).toContain('afterSignOut')
  })
})
