import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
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
  removesOtherAccountBotLink,
  stampBotLinkOwners
} from '../../shared/bot-link-owners'
import { BotSchema, type Bot } from '../../shared/bot-types'
import { webhookRuleId } from '../../shared/connector-webhook-contract'
import {
  CONNECT_ACCOUNT_CHANGED,
  CONNECTOR_PATHS
} from '../../shared/connectors/connector-cloud-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { ConnectorCloud } from '../connector-cloud/connector-cloud'
import { SIGNED_OUT } from '../connector-cloud/connector-cloud-request'
import { connectorBots } from '../connector-cloud/connector-places'
import { hostNeedsConnector } from '../connector-cloud/connector-connection-need'
import { connectorAccountOwner } from '../connector-cloud/connector-token-mint'
import { connectorTriggers } from '../connector-cloud/connector-triggers'
import { FakeConnectorCloud } from '../connector-cloud/fake-connector-cloud.test-fixture'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { FakeWakeSockets } from '../connector-cloud/fake-wake-socket.test-fixture'
import { OrcaAccountService } from '../orca-profiles/orca-account-service'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_GITHUB_METHODS } from '../runtime/rpc/methods/bots-github'
import { BOT_LINEAR_METHODS } from '../runtime/rpc/methods/bots-linear'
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

  it('preserves newer-agent webhooks per account across cold restarts', async () => {
    const dir = tempDir('orca-wh-newer-')
    let currentAccount: { userId: string; email?: string } = {
      userId: 'user-a',
      email: 'jane@acme.com'
    }
    const automations: Automation[] = [
      makeAutomation('auto-a', 'Deploy A', [
        { id: webhookRuleId(HOOK_A), source: 'webhook', event: 'call', rev: 1 }
      ]),
      makeAutomation('auto-b', 'Deploy B', [
        { id: webhookRuleId(HOOK_B), source: 'webhook', event: 'call', rev: 1 }
      ])
    ]
    const makeService = () =>
      new WebhookHostService({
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
        newerAgentBotIds: () => new Set(['bot-cos']),
        bot: () => makeBot(),
        notifyOwner: () => {},
        runForEvent: async () => null,
        routes: {
          ...webhookCloudCalls(() => null),
          list: vi.fn(async () => ({ ok: true as const, value: { hooks: [] } })),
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
      })

    // A saves a hook on a newer-agent bot, then signs out and the app restarts.
    await makeService().card(HOOK_A)
    const ledgerAfterA = JSON.parse(readFileSync(join(dir, 'webhook-host.json'), 'utf8'))
    expect(ledgerAfterA.hooks).toEqual([])

    // Cold restart signed in as B: A's newer-agent hook is preserved as Other account and survives B's write.
    currentAccount = { userId: 'user-b', email: 'bob@acme.com' }
    const serviceB = makeService()
    expect(serviceB.ownsHook(HOOK_A)).toBe(false)
    expect(await serviceB.list('bot-cos')).toMatchObject([
      { hookId: HOOK_A, ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' }
    ])
    await serviceB.card(HOOK_B)
    const ledgerAfterB = JSON.parse(readFileSync(join(dir, 'webhook-host.json'), 'utf8'))
    expect(ledgerAfterB.hooks).toEqual([])
    expect(ledgerAfterB.otherAccounts?.['user-a']?.hooks ?? []).toEqual([])

    // Second cold restart back as A: A's newer-agent hook returns intact.
    currentAccount = { userId: 'user-a', email: 'jane@acme.com' }
    const serviceA2 = makeService()
    expect(serviceA2.ownsHook(HOOK_A)).toBe(true)
    expect(serviceA2.ownsHook(HOOK_B)).toBe(false)
  })
})

describe('main-process remove guards for Linear and GitHub', () => {
  it('refuses unlinking or dropping another account’s Linear and GitHub connectors', async () => {
    const botA = makeBot()
    const call = vi.fn().mockResolvedValue({ ok: true, value: undefined })
    const makeContext = (account: string, bots: Bot[]) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unlink handlers read only bots and connector cloud.
      ({
        runtime: {
          bots: { assertEnabled: () => {}, list: () => bots },
          getConnectorCloud: () => ({
            call,
            signedInAccount: () => account,
            knownAccount: () => account
          })
        }
      }) as unknown as RpcContext

    const linearUnlink = BOT_LINEAR_METHODS.find((m) => m.name === 'bots.linear.unlink')!
    const githubUnlink = BOT_GITHUB_METHODS.find((m) => m.name === 'bots.github.unlink')!

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid unlink params.
    const linearParams = { workspaceId: 'L1' } as never
    const linearRes = await linearUnlink.handler(linearParams, makeContext('user-b', [botA]))
    expect(linearRes).toEqual({ ok: false, error: CONNECT_ACCOUNT_CHANGED })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid unlink params.
    const githubParams = { userId: 'gh-1' } as never
    const githubRes = await githubUnlink.handler(githubParams, makeContext('user-b', [botA]))
    expect(githubRes).toEqual({ ok: false, error: CONNECT_ACCOUNT_CHANGED })
    expect(call).not.toHaveBeenCalled()

    // Direct bot update guard refuses dropping A's Linear or GitHub link while signed in as B.
    expect(
      removesOtherAccountBotLink(botA, { ...botA, linear: null, linearWorkspaces: [] }, 'user-b')
    ).toBe(true)
    expect(removesOtherAccountBotLink(botA, { ...botA, github: null }, 'user-b')).toBe(true)
    expect(
      removesOtherAccountBotLink(botA, { ...botA, linear: null, linearWorkspaces: [] }, 'user-a')
    ).toBe(false)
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

  async function runScenario(directSwitch: boolean, options: { failBackfill?: boolean } = {}) {
    installMemorySealing()
    const userDataPath = tempDir(`orca-switch-${directSwitch ? 'direct' : 'signout'}-`)
    const active = ensureActiveOrcaProfile(userDataPath)
    const hookOrder: string[] = []
    // Unowned legacy link on A: backfill must stamp both ownerUserId and ownerEmail before B commits.
    let bot = makeBot({
      slack: { appId: 'A1', teamId: 'T1' },
      slackApps: [{ appId: 'A1', teamId: 'T1' }],
      linear: null,
      linearWorkspaces: [],
      github: null
    })
    const fakeCloud = new FakeConnectorCloud()
    fakeCloud.signedIn.add('user-a')
    fakeCloud.signedIn.add('user-b')
    fakeCloud.features = ['slack.teams']
    const wake = new FakeWakeSockets()
    const seam = fakeSeam()
    const helloInputListeners = new Set<() => void>()
    const notifyBotsWritten = () => {
      for (const listener of helloInputListeners) {
        listener()
      }
    }

    const baseMachine = fakeMachine(() => seam)
    const connector = new ConnectorCloud({
      userDataPath,
      origin: fakeCloud.origin,
      isFenced: () => false,
      account: () => connectorAccountOwner(userDataPath)?.userId ?? null,
      mintFor: (acct) => fakeCloud.mintFor(acct),
      fetchImpl: fakeCloud.fetch,
      wakeSocketFactory: wake.factory,
      machine: {
        ...baseMachine,
        bots: () =>
          connectorBots(
            { getBots: () => [bot] },
            true,
            [],
            connector.cloudFeatures(),
            undefined,
            undefined,
            connector.signedInAccount()
          ),
        wantsConnection: () => hostNeedsConnector([bot], [], connector.signedInAccount()),
        onHelloInputsChanged: (listener) => {
          helloInputListeners.add(listener)
        }
      }
    })
    connector.connect()

    const sharesByAccount: Record<string, MineShare[]> = {
      'user-a': [shareFor('share-a', 'Ada')],
      'user-b': []
    }
    const cloud: SharedBotsCloud = {
      mine: async () => {
        const acct = connector.signedInAccount()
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
      account: () => connector.signedInAccount(),
      cloud: () => cloud,
      publish: () => {},
      now: () => 1_000
    })

    const leaveObservations: { connectorAccount: string | null; diskAccount: string | null }[] = []

    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      activeProfileId: () => active.profile.id,
      hooks: {
        onBeforeAccountLeave: async (leaving) => {
          hookOrder.push(`leave:${leaving.userId}`)
          leaveObservations.push({
            connectorAccount: connector.signedInAccount(),
            diskAccount: connectorAccountOwner(userDataPath)?.userId ?? null
          })
          if (options.failBackfill) {
            throw new Error('disk_write_failed')
          }
          const patch = backfillBotLinkOwners(bot, leaving)
          if (patch) {
            bot = { ...bot, ...patch }
            // Mirrors BotController.update -> onBotsWritten -> helloInputsChanged -> reconcile().
            notifyBotsWritten()
          }
        },
        onBeforeSignOut: () => {
          hookOrder.push('beforeSignOut')
          connector.signOutStarted()
          void sharedHosts.refresh()
        },
        onAfterSignOut: () => {
          hookOrder.push('afterSignOut')
          connector.signOutFinished()
          void sharedHosts.refresh()
        },
        onAuthMutation: () => {
          hookOrder.push('authMutation')
          connector.accountChanged()
          void sharedHosts.refresh()
        },
        onSignedIn: () => {
          hookOrder.push('signedIn')
          connector.signedIn()
        }
      }
    })

    const signIn = async (userId: string, email: string) => {
      mockExchange.mockResolvedValueOnce(exchangeFor(userId, email))
      return account.signInWithCode(authConfig, dummyCode)
    }

    // Sign in as A and wait for A's real ConnectorCloud hello to reach the fake cloud.
    expect((await signIn('user-a', 'jane@acme.com')).status).toBe('connected')
    await vi.waitFor(() => expect(fakeCloud.hellos.length).toBeGreaterThanOrEqual(1))
    await sharedHosts.refresh()
    expect(sharedHosts.listed().map((entry) => entry.shareId)).toEqual(['share-a'])

    if (options.failBackfill) {
      hookOrder.length = 0
      const failed = await signIn('user-b', 'bob@acme.com')
      connector.fence()
      sharedHosts.stop()
      await sharedHosts.flushed()
      return {
        failed,
        diskAccountAfterFailure: connectorAccountOwner(userDataPath)?.userId ?? null,
        connectorAccountAfterFailure: connector.signedInAccount(),
        fakeCloud,
        bot,
        hookOrder,
        leaveObservations
      }
    }

    // Move A -> B.
    if (!directSwitch) {
      await account.signOut()
    }
    expect((await signIn('user-b', 'bob@acme.com')).status).toBe('connected')
    await sharedHosts.refresh()
    expect(sharedHosts.listed()).toEqual([])
    expect(bot.slack).toEqual({
      appId: 'A1',
      teamId: 'T1',
      ownerUserId: 'user-a',
      ownerEmail: 'jane@acme.com'
    })
    expect(otherAccountOwner(bot.slack, 'user-b')).toEqual({
      userId: 'user-a',
      email: 'jane@acme.com'
    })
    // Ordering invariant: B never minted a connector token or sent a hello with A's connectors.
    const accountForToken = (token: string | null) =>
      fakeCloud.minted.find((entry) => entry.token === token)?.account ?? null
    const hellosAsB = fakeCloud.requests.filter(
      (req) => req.path === CONNECTOR_PATHS.hello && accountForToken(req.token) === 'user-b'
    )
    expect(hellosAsB).toEqual([])
    expect(connector.isIdle()).toBe(true)

    // Move B -> A: A's connector reconnects and received shares return.
    const hellosBeforeReturn = fakeCloud.hellos.length
    if (!directSwitch) {
      await account.signOut()
    }
    expect((await signIn('user-a', 'jane@acme.com')).status).toBe('connected')
    await vi.waitFor(() => expect(fakeCloud.hellos.length).toBeGreaterThan(hellosBeforeReturn))
    await sharedHosts.refresh()
    const finalShares = sharedHosts.listed().map((entry) => ({
      shareId: entry.shareId,
      botName: entry.botName,
      accepted: entry.acceptedAt !== undefined
    }))
    connector.fence()
    sharedHosts.stop()
    await sharedHosts.flushed()
    return { finalShares, bot, hookOrder, leaveObservations, fakeCloud }
  }

  it('stops and stamps A before B commits via real ConnectorCloud and matches sign-out + sign-in across A -> B -> A', async () => {
    const direct = await runScenario(true)
    const explicit = await runScenario(false)

    // In direct switch, A's connector was already stopped (null) while disk was STILL user-a.
    expect(direct.leaveObservations[0]).toEqual({
      connectorAccount: null,
      diskAccount: 'user-a'
    })
    expect(direct.hookOrder.indexOf('beforeSignOut')).toBeLessThan(
      direct.hookOrder.indexOf('leave:user-a')
    )
    expect(direct.hookOrder.indexOf('leave:user-a')).toBeLessThan(
      direct.hookOrder.indexOf('afterSignOut')
    )
    expect(direct.finalShares).toEqual([{ shareId: 'share-a', botName: 'Ada', accepted: true }])
    expect(direct.finalShares).toEqual(explicit.finalShares)
    expect(direct.bot.slack).toEqual(explicit.bot.slack)
  })

  it('refuses the switch loudly with a plain message and runs onAfterSignOut then onAuthMutation if stamping fails', async () => {
    const outcome = await runScenario(true, { failBackfill: true })

    expect(outcome.failed).toMatchObject({
      status: 'failed',
      error:
        "Couldn't save which account owns your agents' connectors, so the switch was stopped. Try again."
    })
    expect(outcome.diskAccountAfterFailure).toBe('user-a')
    expect(outcome.fakeCloud.minted.some((entry) => entry.account === 'user-b')).toBe(false)
    // onAuthMutation runs right after onAfterSignOut so A's phone relay restarts with A's connector.
    expect(outcome.hookOrder).toEqual([
      'beforeSignOut',
      'leave:user-a',
      'afterSignOut',
      'authMutation'
    ])
  })
})
