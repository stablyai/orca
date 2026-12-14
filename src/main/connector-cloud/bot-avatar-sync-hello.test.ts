import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CONNECTOR_PATHS } from '../../shared/connectors/connector-cloud-contract'
import { makeTestBot } from '../bots/bot.test-fixture'
import { BotSlackIconShownRecords } from '../bots/bot-slack-icon-shown'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ConnectorCloud } from './connector-cloud'
import { ConnectorTurnEvents } from './connector-turn-events'
import { FakeConnectorCloud } from './fake-connector-cloud.test-fixture'
import { fakeSeam } from './fake-connector-seam.test-fixture'

const state: {
  fake: FakeConnectorCloud
  avatarAttempts: { path: string; status: number }[]
} = {
  fake: new FakeConnectorCloud(),
  avatarAttempts: []
}

const fetchWithAvatarRoute: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input))
  const match = /^\/v1\/connector\/bots\/([^/]+)\/avatar$/.exec(url.pathname)
  if (match) {
    const botId = decodeURIComponent(match[1] ?? '')
    const known = state.fake.registeredBots.includes(botId)
    const status = known ? 204 : 404
    state.avatarAttempts.push({ path: url.pathname, status })
    return known
      ? new Response(null, { status: 204 })
      : Response.json({ error: 'unknown_bot' }, { status: 404 })
  }
  return await state.fake.fetch(input, init)
}

vi.mock('../orca-profiles/cloud-auth/profile-cloud-auth-config', () => ({
  getOrcaCloudAuthConfig: () => ({
    configured: true,
    config: { connectorTokenEndpoint: 'https://auth.test/token' }
  })
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  hasAppEnvironment: () => true,
  getAppEnvironment: () => ({ isPackaged: () => false, getVersion: () => '1.0.0' })
}))
vi.mock('./connector-origin', () => ({
  resolveConnectorOrigin: () => state.fake.origin
}))
vi.mock('./connector-token-mint', () => ({
  connectorAccount: () => 'ada',
  connectorAccountCloudCall: () => async () => ({ ok: false, status: null, error: null }),
  connectorAccountName: () => 'Ada',
  desktopConnectorCredentials: () => ({
    mintFor: (account: string) => state.fake.mintFor(account),
    fetchImpl: fetchWithAvatarRoute
  })
}))
vi.mock('../google/google-connect', () => ({ getGoogleConnect: () => null }))
vi.mock('../google/google-credential-store', () => ({ onGoogleAccountWritten: () => () => {} }))
vi.mock('../runtime/rpc/methods/bots-composio-upkeep', () => ({
  installComposioUpkeep: () => ({ soon: () => {}, stop: () => {} })
}))
vi.mock('../lark/lark-host-install', () => ({
  installLarkHost: () => ({ stop: () => {}, ensureStarted: async () => null })
}))
vi.mock('../dingtalk/dingtalk-host-install', () => ({
  installDingTalkHost: () => ({ stop: () => {}, ensureStarted: async () => null })
}))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  isActiveCloudFlagOff: () => false,
  onTeamCapabilitiesInvalidated: () => () => {},
  onTeamFeatureBlockChanged: () => () => {}
}))
vi.mock('../bots/bot-access-request-watch', () => ({
  botAccessSeenFile: (dir: string) => join(dir, 'access-seen.json'),
  createBotAccessRequestWatch: () => ({ start: () => () => {} })
}))
vi.mock('../bots/bot-access-host', () => ({ botAccessHost: () => ({}) }))
vi.mock('../bots/bot-could-not-finish', () => ({
  notifyBotCouldNotFinish: () => {},
  runtimeBotOwnerNotice: () => ({})
}))
vi.mock('../bots/team-share/team-sharing-switch', () => ({
  onTeamSharingSwitched: () => () => {},
  teamSharingOn: () => false
}))
vi.mock('../automations/bot-automation-ref-migration', () => ({
  botPlaceMigrationOnHello: () => () => {}
}))
vi.mock(
  '../native-chat/agent-session-journal/connector-replies/journal-connector-stop-coverage',
  () => ({ installConnectorStopCoverage: () => {} })
)
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => null,
  onStructuredAgentSessionHostChanged: () => () => {}
}))

import { installConnectorHost } from './connector-host-install'
import { settle } from './connector-poll-client.test-fixture'

let userDataPath: string | null = null

afterEach(async () => {
  vi.useRealTimers()
  await ConnectorTurnEvents.settled()
  if (userDataPath) {
    rmSync(userDataPath, { recursive: true, force: true })
    userDataPath = null
  }
})

it('retries a 404 avatar upload immediately when PUT /hello succeeds through installConnectorHost', async () => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    now: 1_800_000_000_000
  })
  userDataPath = mkdtempSync(join(tmpdir(), 'orca-host-hello-avatar-'))
  state.fake = new FakeConnectorCloud()
  state.avatarAttempts = []

  const discordBot = makeTestBot({
    id: 'agent-discord-1',
    avatar: 'mascot:A1',
    slack: null,
    github: null,
    discordServers: [{ guildId: '200000000000000001', guildName: 'Alpha Server' }]
  })
  const seam = fakeSeam()
  const holder: { cloud: ConnectorCloud | null } = { cloud: null }
  const shownRecords = new BotSlackIconShownRecords({
    read: async () => null,
    write: async () => {},
    exists: () => true
  })

  const runtimeStub = {
    botCloudAuth: null,
    botAccessWatch: null,
    connectorGitHubInstallations: null,
    botWork: {},
    botItems: { numbers: { known: async () => null } },
    setConnectorCloud: (next: ConnectorCloud | null) => {
      holder.cloud = next
    },
    getConnectorCloud: () => holder.cloud,
    setWebhooks: () => {},
    onClientEvent: () => () => {},
    onBotsWritten: () => () => {},
    onBotShareHostKeyReady: () => () => {},
    notifyBotsChanged: () => {},
    notifyBotAccessRequestsChanged: () => {},
    readMachineName: () => 'Test Mac',
    machineNameReady: async () => {},
    getExternalConversationSeam: () => seam.seam,
    updateAutomation: async () => {},
    deleteAutomation: async () => {},
    runAutomationForEvent: async () => {},
    bots: {
      enabled: () => true,
      list: () => [discordBot],
      readAvatarImage: async () => null,
      slackIcons: {
        onStored: () => () => {},
        read: async () => null,
        shownRecords
      }
    }
  }
  const storeStub = {
    getBots: () => [discordBot],
    getFolderWorkspaces: () => [],
    listAutomations: () => [],
    listAutomationRuns: () => [],
    onSettingsChanged: () => () => {},
    getSettings: () => ({})
  }

  // Hold PUT /hello so the initial avatar pass races ahead of it and gets 404 unknown_bot.
  state.fake.holdBefore.add(CONNECTOR_PATHS.hello)
  const host = installConnectorHost({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installConnectorHost reads only these stubbed runtime fields.
    runtime: runtimeStub as unknown as OrcaRuntimeService,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installConnectorHost reads only these stubbed store fields.
    store: storeStub as unknown as Store,
    userDataPath,
    kind: 'desktop',
    isFenced: () => false
  })

  try {
    expect(holder.cloud).not.toBeNull()
    holder.cloud?.connect()

    // Initial avatar upload lands before PUT /hello commits -> 404 unknown_bot (enters 60s backoff).
    await settle()
    expect(state.avatarAttempts).toEqual([
      { path: `/v1/connector/bots/${discordBot.id}/avatar`, status: 404 }
    ])
    expect(state.fake.requestsTo(CONNECTOR_PATHS.hello)).toHaveLength(1)

    // Release PUT /hello -> cloud registers the bot and returns 200; helloAnswered must trigger
    // avatar sync immediately without waiting out the 60s retry timer.
    state.fake.release(CONNECTOR_PATHS.hello)
    await settle()
    expect(state.avatarAttempts).toEqual([
      { path: `/v1/connector/bots/${discordBot.id}/avatar`, status: 404 },
      { path: `/v1/connector/bots/${discordBot.id}/avatar`, status: 204 }
    ])
    expect(state.fake.registeredBots).toContain(discordBot.id)
  } finally {
    holder.cloud?.signOutStarted()
    host.stop()
  }
})
