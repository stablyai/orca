import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotGroupOffer } from '#shared/bots/groups/bot-group-offer'
import { NativeChatBotGroupOfferCard } from './NativeChatBotGroupOfferCard'

function makeBot(id: string, name: string, createdAt: number, avatar: string | null = null): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt,
    updatedAt: createdAt
  }
}

const atlas = makeBot('atlas', 'Atlas', 1, 'mascot:P3')
const scout = makeBot('scout', 'Scout', 2, 'mascot:H1')
const ledger = makeBot('ledger', 'Ledger', 3, 'mascot:D1')

const launchCrew: BotGroupOffer = {
  botId: atlas.id,
  offerId: 'offer-launch-crew',
  name: 'Launch crew',
  members: [
    { botId: atlas.id, name: atlas.name },
    { botId: scout.id, name: scout.name },
    { botId: ledger.id, name: ledger.name }
  ],
  purpose: 'Coordinate PR reviews, release readiness, and weekly spend checks.',
  offeredAt: 1000
}

const createdGroup: BotGroup = {
  id: 'group-launch-crew',
  name: 'Launch crew',
  hostId: 'local',
  revision: 1,
  folder: 'launch-crew',
  folderWorkspaceId: 'fw-group-launch-crew',
  createdAt: 2000,
  members: [
    { botId: atlas.id, sessionId: 'bot-group-member-atlas' },
    { botId: scout.id, sessionId: 'bot-group-member-scout' },
    { botId: ledger.id, sessionId: 'bot-group-member-ledger' }
  ],
  replyMode: { kind: 'bot', botId: atlas.id },
  fromOfferId: launchCrew.offerId
}

function setupOffer(bots: Bot[], groups: BotGroup[] = []): () => void {
  return () => {
    stubBots(bots, undefined, {
      results: { 'bots.groups.list': { groups } }
    })
    publishBotGroups(groups)
  }
}

function Card({ offer: card }: { offer: BotGroupOffer }): React.JSX.Element {
  return (
    <div className="p-4">
      <NativeChatBotGroupOfferCard offer={card} messageId={`msg-${card.offerId}`} fallback="" />
    </div>
  )
}

export const offer = defineFixture({
  width: 480,
  setup: setupOffer([atlas, scout, ledger]),
  render: () => <Card offer={launchCrew} />
})

export const created = defineFixture({
  width: 480,
  setup: setupOffer([atlas, scout, ledger], [createdGroup]),
  render: () => <Card offer={launchCrew} />
})

export const memberGone = defineFixture({
  width: 480,
  setup: setupOffer([atlas, scout]),
  render: () => <Card offer={launchCrew} />
})

const remoteServerId = 'srv-remote'
const remoteHostId = `runtime:${remoteServerId}` as const
const remoteOwner = {
  target: { kind: 'environment' as const, environmentId: remoteServerId },
  sessionId: 'fixture',
  worktreeId: 'folder:fw-atlas'
}

export const desktopOnly = defineFixture({
  width: 480,
  store: {
    runtimeEnvironments: [
      {
        id: remoteServerId,
        name: 'bot-server',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: remoteServerId,
        endpoints: [],
        preferredEndpointId: remoteServerId
      }
    ]
  },
  setup: () => {
    setBotHostListing({
      hosts: [
        { hostId: 'local', state: 'live' },
        { hostId: remoteHostId, state: 'live' }
      ],
      updateNeeded: []
    })
    stubBots([])
    stubServerBots({ [remoteServerId]: [atlas, scout, ledger] })
    publishBots([atlas, scout, ledger], { threadReplies: false, webhooks: undefined }, remoteHostId)
    publishBotGroups([])
  },
  render: () => (
    <NativeChatVisualOwnerContext.Provider value={remoteOwner}>
      <Card offer={launchCrew} />
    </NativeChatVisualOwnerContext.Provider>
  )
})
