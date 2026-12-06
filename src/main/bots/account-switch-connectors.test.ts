import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ProfileCloudClient from '../orca-profiles/cloud-auth/profile-cloud-client'

const { mockExchange, mockRevoke } = vi.hoisted(() => ({
  mockExchange: vi.fn(),
  mockRevoke: vi.fn(async (_config?: unknown, _session?: unknown) => {})
}))

vi.mock('../orca-profiles/cloud-auth/profile-cloud-client', async (importOriginal) => ({
  ...(await importOriginal<typeof ProfileCloudClient>()),
  exchangeOrcaCloudAuthCode: mockExchange,
  revokeOrcaCloudSession: mockRevoke
}))

import {
  backfillBotLinkOwners,
  backfillControllerBotLinkOwners,
  otherAccountOwner,
  removesOtherAccountBotLink,
  stampBotLinkOwners
} from '../../shared/bot-link-owners'
import { BotSchema, type Bot } from '../../shared/bot-types'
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
import * as ProfileCloudAuthConfig from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { readCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import {
  beginCloudConnectAttempt,
  markCloudConnectAttemptLinked
} from '../orca-profiles/cloud-auth/profile-cloud-connect-attempts'
import { commitExchangedCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-commit'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_GITHUB_METHODS } from '../runtime/rpc/methods/bots-github'
import { BOT_LINEAR_METHODS } from '../runtime/rpc/methods/bots-linear'
import { SharedBotHosts } from './shared-with-me/shared-bot-hosts'
import * as RuntimeEnvConnections from '../ipc/runtime-environments/connections/runtime-environment-request-connections'
import type { MineShare } from './shared-with-me/shared-bot-pairing'
import type { SharedBotsCloud } from './shared-with-me/shared-bots-cloud'
import type { SharedBotHostsState } from '../../shared/bots/shared-bot-hosts'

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
  const linear = {
    workspaceId: 'L1',
    workspaceName: 'Globex',
    ownerUserId: 'user-a',
    ownerEmail: 'jane@acme.com'
  }
  const slack = { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' }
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
    slack,
    slackApps: [slack],
    linear,
    linearWorkspaces: [linear],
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

  it('flushes bot store every time (including retries after a failed flush) and propagates flush errors', async () => {
    let saved = makeBot({
      slack: { appId: 'A1', teamId: 'T1' },
      slackApps: [{ appId: 'A1', teamId: 'T1' }],
      linear: null,
      linearWorkspaces: [],
      github: null
    })
    const events: string[] = []
    let failFirstFlush = true
    const controller = {
      list: () => [saved],
      update: async (_id: string, patch: (bot: Bot) => Partial<Bot> | null) => {
        events.push('update')
        const next = patch(saved)
        if (next) {
          saved = { ...saved, ...next }
        }
      },
      flush: async () => {
        events.push('flush')
        if (failFirstFlush) {
          failFirstFlush = false
          throw new Error('sqlite_full')
        }
      }
    }

    await expect(
      backfillControllerBotLinkOwners(controller, { userId: 'user-a', email: 'jane@acme.com' })
    ).rejects.toThrow('sqlite_full')
    expect(events).toEqual(['update', 'flush'])

    // Retry when already stamped in memory must still flush so stamps reach disk before B commits.
    await backfillControllerBotLinkOwners(controller, { userId: 'user-a', email: 'jane@acme.com' })
    expect(events).toEqual(['update', 'flush', 'flush'])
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
      makeAutomation('auto-gh', 'GitHub rule', [{ id: 't3', source: 'github', event: 'pr_opened' }])
    ]
    const store = { getBots: () => [bot] }
    const features = new Set(['slack.teams'])

    const bBots = connectorBots(store, true, ['999'], features, undefined, undefined, 'user-b')
    const bTriggers = connectorTriggers(automations, () => false, {
      bots: [bot],
      accountUserId: 'user-b'
    })
    expect(bBots[0]?.sharedAppWorkspaces).toEqual([])
    expect(bBots[0]?.members).toEqual([])
    expect(bTriggers).toEqual([])
    expect(hostNeedsConnector([bot], bTriggers, 'user-b')).toBe(false)

    const aBots = connectorBots(store, true, ['999'], features, undefined, undefined, 'user-a')
    const aTriggers = connectorTriggers(automations, () => false, {
      bots: [bot],
      accountUserId: 'user-a'
    })
    expect(aBots[0]?.sharedAppWorkspaces?.map((ws) => `${ws.source}:${ws.workspaceId}`)).toEqual([
      'slack:T1',
      'linear:L1',
      'github:999'
    ])
    expect(aBots[0]?.members).toEqual(['U1'])
    expect(aTriggers.map((t) => t.automationId)).toEqual(['auto-slack', 'auto-linear', 'auto-gh'])
    expect(hostNeedsConnector([bot], aTriggers, 'user-a')).toBe(true)
  })

  it('scopes Slack members and Slack/Linear triggers to the signed-in account’s workspaces', () => {
    const bot = makeBot({
      members: [
        { id: 'U_LEGACY', name: 'Legacy', source: 'slack' },
        { id: 'UA', name: 'Alice', source: 'slack', workspaceId: 'T1' },
        { id: 'UB', name: 'Bob', source: 'slack', workspaceId: 'T2' }
      ],
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' },
      slackApps: [
        { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a', ownerEmail: 'jane@acme.com' },
        { appId: 'A2', teamId: 'T2', ownerUserId: 'user-b', ownerEmail: 'bob@acme.com' }
      ],
      linear: { workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' },
      linearWorkspaces: [
        { workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' },
        { workspaceId: 'L2', workspaceName: 'Initech', ownerUserId: 'user-b' }
      ]
    })
    const automations: Automation[] = [
      makeAutomation('auto-slack-a', 'Slack A', [
        { id: 'ts-a', source: 'slack', event: 'mentioned', in: ['slack:T1:C1'] }
      ]),
      makeAutomation('auto-slack-b', 'Slack B', [
        { id: 'ts-b', source: 'slack', event: 'mentioned', in: ['slack:T2:C2'] }
      ]),
      makeAutomation('auto-linear-a', 'Linear A', [
        { id: 'tl-a', source: 'linear', event: 'issue_created', in: ['linear:L1:team:eng'] }
      ]),
      makeAutomation('auto-linear-b', 'Linear B', [
        { id: 'tl-b', source: 'linear', event: 'issue_created', project: ['linear:L2:project:p1'] }
      ])
    ]
    const features = new Set(['slack.teams'])
    const bBots = connectorBots(
      { getBots: () => [bot] },
      true,
      [],
      features,
      undefined,
      undefined,
      'user-b'
    )
    expect(bBots[0]?.members).toEqual(['UB'])
    expect(bBots[0]?.sharedAppWorkspaces?.map((ws) => `${ws.source}:${ws.workspaceId}`)).toEqual([
      'slack:T2',
      'linear:L2'
    ])

    const aBots = connectorBots(
      { getBots: () => [bot] },
      true,
      [],
      features,
      undefined,
      undefined,
      'user-a'
    )
    expect(aBots[0]?.members).toEqual(['U_LEGACY', 'UA'])

    const bTriggers = connectorTriggers(automations, () => false, {
      bots: [bot],
      accountUserId: 'user-b'
    })
    expect(bTriggers.map((t) => t.automationId)).toEqual(['auto-slack-b', 'auto-linear-b'])
  })

  it('keeps legacy non-ref triggers working for the signed-in owner, including lowercase Slack thread team ids', () => {
    const bot = makeBot({
      slack: { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
      slackApps: [
        { appId: 'A1', teamId: 'T1', ownerUserId: 'user-a' },
        { appId: 'A2', teamId: 'T2', ownerUserId: 'user-b' }
      ],
      linear: { workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' },
      linearWorkspaces: [
        { workspaceId: 'L1', workspaceName: 'Globex', ownerUserId: 'user-a' },
        { workspaceId: 'L2', workspaceName: 'Initech', ownerUserId: 'user-b' }
      ]
    })
    const legacyAutomations: Automation[] = [
      makeAutomation('legacy-slack-channel', 'Bare channel', [
        { id: 'ls1', source: 'slack', event: 'message', in: ['C0123ABCD'] }
      ]),
      makeAutomation('legacy-slack-thread', 'Old thread', [
        { id: 'ls2', source: 'slack', event: 'message', subject: 'T1:C0123:1712.0001' }
      ]),
      makeAutomation('legacy-slack-thread-lower', 'Old thread lowercase team', [
        { id: 'ls3', source: 'slack', event: 'message', subject: 't1:c0123:1712.0001' }
      ]),
      makeAutomation('legacy-linear-team', 'Linear team key', [
        { id: 'll1', source: 'linear', event: 'issue_created', in: ['ENG'] }
      ]),
      makeAutomation('legacy-linear-issue', 'Linear issue key', [
        { id: 'll2', source: 'linear', event: 'mentioned', subject: 'ENG-123' }
      ])
    ]

    const asA = connectorTriggers(legacyAutomations, () => false, {
      bots: [bot],
      accountUserId: 'user-a'
    })
    expect(asA.map((t) => t.automationId)).toEqual([
      'legacy-slack-channel',
      'legacy-slack-thread',
      'legacy-slack-thread-lower',
      'legacy-linear-team',
      'legacy-linear-issue'
    ])

    // B owns T2/L2, so workspace-scoped T1/t1 thread rules are excluded while unscoped legacy rules still fall back to B's owned links.
    const asB = connectorTriggers(legacyAutomations, () => false, {
      bots: [bot],
      accountUserId: 'user-b'
    })
    expect(asB.map((t) => t.automationId)).toEqual([
      'legacy-slack-channel',
      'legacy-linear-team',
      'legacy-linear-issue'
    ])

    // An account with no owned links on this bot gets none of them.
    expect(
      connectorTriggers(legacyAutomations, () => false, { bots: [bot], accountUserId: 'user-c' })
    ).toEqual([])
  })
})

describe('main-process remove guards for Linear and GitHub', () => {
  it('refuses unlinking another account’s Linear workspace while allowing B’s own GitHub unlink and guarding local bot links', async () => {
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
    expect(call).not.toHaveBeenCalled()

    // B's own GitHub login unlink/reconnect is scoped to B in cloud and must not be blocked by A's local bot.github.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: valid unlink params.
    const githubParams = { userId: 'gh-b' } as never
    const githubRes = await githubUnlink.handler(githubParams, makeContext('user-b', [botA]))
    expect(githubRes).toEqual({ ok: true, value: undefined })
    expect(call).toHaveBeenCalledTimes(1)

    // Direct bot update guard still refuses dropping A's Linear or GitHub link while signed in as B.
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
    let fenced = false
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
      isFenced: () => fenced,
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
      const connectorAccountAfterFailure = connector.signedInAccount()
      fenced = true
      connector.fence()
      sharedHosts.stop()
      await sharedHosts.flushed()
      return {
        failed,
        diskAccountAfterFailure: connectorAccountOwner(userDataPath)?.userId ?? null,
        connectorAccountAfterFailure,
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
    fenced = true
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

  it('cancels a racing commit if an earlier attempt commits during beforeCommit', async () => {
    installMemorySealing()
    const userDataPath = tempDir('orca-switch-race-')
    const active = ensureActiveOrcaProfile(userDataPath)
    const initial = await commitExchangedCloudSession({
      config: authConfig,
      profileId: active.profile.id,
      userDataPath,
      attempt: beginCloudConnectAttempt(),
      exchange: exchangeFor('user-a', 'jane@acme.com')
    })
    expect(initial.status).toBe('committed')

    const attempt1 = beginCloudConnectAttempt()
    const attempt2 = beginCloudConnectAttempt()
    const racing = await commitExchangedCloudSession({
      config: authConfig,
      profileId: active.profile.id,
      userDataPath,
      attempt: attempt2,
      exchange: exchangeFor('user-c', 'carl@acme.com'),
      guards: {
        beforeCommit: async () => {
          // attempt1 < attempt2 commits B while attempt2 awaits beforeCommit, so attempt2 is not superseded by number.
          markCloudConnectAttemptLinked(attempt1)
        }
      }
    })
    expect(racing).toEqual({ status: 'cancelled' })
    expect(connectorAccountOwner(userDataPath)?.userId).toBe('user-a')
  })

  it('clears previous account’s received shares synchronously on switch while keeping entries on disk', async () => {
    const userDataPath = tempDir('orca-switch-shares-sync-')
    let currentAccount: string | null = 'user-a'
    const published: SharedBotHostsState[] = []
    const endConnections = vi.spyOn(RuntimeEnvConnections, 'closeRemoteRuntimeRequestConnection')
    let releaseBRead: () => void = () => {}
    const bReadPending = new Promise<void>((resolve) => {
      releaseBRead = resolve
    })
    const cloud: SharedBotsCloud = {
      mine: async () =>
        currentAccount === 'user-a'
          ? { ok: true, value: { v: 1, shares: [shareFor('share-a', 'Ada')] } }
          : (await bReadPending,
            { ok: false, status: 503, error: 'unavailable', retryAfterMs: null }),
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async () => ({ ok: true, value: { status: 'held' } })
    }
    const hosts = new SharedBotHosts({
      userDataPath,
      account: () => currentAccount,
      cloud: () => cloud,
      publish: (state) => published.push(state),
      now: () => 1_000
    })
    try {
      await hosts.refresh()
      expect(hosts.listed().map((entry) => entry.shareId)).toEqual(['share-a'])
      const envId = hosts.store.list()[0]!.environmentId
      currentAccount = 'user-b'
      endConnections.mockClear()
      const bRead = hosts.refresh()
      expect(hosts.listed()).toEqual([])
      expect(hosts.views()).toEqual([])
      expect(published.at(-1)?.hosts).toEqual([])
      expect(endConnections).toHaveBeenCalledWith(envId)
      expect(hosts.store.list().map((entry) => entry.shareId)).toEqual(['share-a'])
      releaseBRead()
      await bRead
      expect(hosts.listed()).toEqual([])
      expect(hosts.store.list().map((entry) => entry.shareId)).toEqual(['share-a'])
    } finally {
      endConnections.mockRestore()
      hosts.stop()
      await hosts.flushed()
    }
  })

  it('does not revoke or sign out a fresh same-account sign-in that commits during sign-out backfill', async () => {
    installMemorySealing()
    const userDataPath = tempDir('orca-signout-race-')
    const active = ensureActiveOrcaProfile(userDataPath)
    const authSpy = vi.spyOn(ProfileCloudAuthConfig, 'getOrcaCloudAuthConfig').mockReturnValue({
      configured: true,
      config: authConfig
    })
    let releaseBackfill = () => {}
    let finishBackfill = () => {}
    const backfillStarted = new Promise<void>((r) => (releaseBackfill = r))
    const backfillGate = new Promise<void>((r) => (finishBackfill = r))
    const account = new OrcaAccountService({
      openBrowser: async () => {},
      userDataPath: () => userDataPath,
      activeProfileId: () => active.profile.id,
      hooks: {
        onBeforeAccountLeave: async () => {
          releaseBackfill()
          await backfillGate
        }
      }
    })
    try {
      mockExchange.mockResolvedValueOnce({
        ...exchangeFor('user-a', 'jane@acme.com'),
        refreshToken: 'refresh-old-a'
      })
      expect((await account.signInWithCode(authConfig, dummyCode)).status).toBe('connected')
      mockRevoke.mockClear()
      const signOutPromise = account.signOut()
      await backfillStarted
      mockExchange.mockResolvedValueOnce({
        ...exchangeFor('user-a', 'jane@acme.com'),
        refreshToken: 'refresh-fresh-a'
      })
      expect((await account.signInWithCode(authConfig, dummyCode)).status).toBe('connected')
      finishBackfill()
      await signOutPromise
      expect(connectorAccountOwner(userDataPath)?.userId).toBe('user-a')
      const saved = readCloudSession(active.profile.id, userDataPath)
      expect(saved.status === 'found' ? saved.session.refreshToken : null).toBe('refresh-fresh-a')
      expect(
        mockRevoke.mock.calls.some(
          ([, session]) =>
            typeof session === 'object' &&
            session !== null &&
            'refreshToken' in session &&
            session.refreshToken === 'refresh-fresh-a'
        )
      ).toBe(false)
    } finally {
      authSpy.mockRestore()
    }
  })
})
