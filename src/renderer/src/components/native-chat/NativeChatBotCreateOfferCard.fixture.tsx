import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotCreateOffer, BotCreateOfferRecord } from '../../../../shared/bots/bot-proposal'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import type { BotOfferSourceState } from '../../../../shared/rpc-contract/bot-remote-offer-params'
import { NewBotDialog } from '../bots/NewBotDialog'
import { NativeChatBotCreateOfferCard } from './NativeChatBotCreateOfferCard'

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

const atlas = makeBot('atlas', 'Atlas', 1)

const cutter: BotCreateOffer = {
  botId: atlas.id,
  offerId: 'offer-cutter',
  offeredAt: 1000,
  proposal: {
    name: 'Cutter',
    purpose: 'Tracks what’s blocking the 1.5 release.',
    watches: 'PRs and checks for milestone 1.5',
    does: 'Keep a short readiness list: failing checks, PRs waiting for review, open blockers.',
    reports: 'Here, weekday mornings',
    templateId: 'release',
    mascot: 'P3',
    worktrees: [
      { id: 'w1', name: 'release-checklist' },
      { id: 'w2', name: 'mobile-keyboard-fix' },
      { id: 'w3', name: 'changelog-1-5' }
    ]
  }
}

const ledger: BotCreateOffer = {
  botId: atlas.id,
  offerId: 'offer-ledger',
  offeredAt: 1000,
  proposal: { name: 'Ledger', purpose: 'Keeps the monthly spend sheet up to date.', mascot: 'D1' }
}

const scout: BotCreateOffer = {
  botId: atlas.id,
  offerId: 'offer-scout',
  offeredAt: 1000,
  proposal: { name: 'Scout', purpose: 'Reads new papers on retrieval.', mascot: 'H1' }
}

function stub(bots: Bot[]): () => void {
  return () => stubBots(bots)
}

function Cards({ offers }: { offers: BotCreateOfferRecord[] }): React.JSX.Element {
  return (
    <div className="flex flex-col gap-3 p-4">
      {offers.map((offer, index) => (
        <NativeChatBotCreateOfferCard
          key={offer.proposal.name}
          offer={offer}
          messageId={`offer-${index}`}
          fallback=""
        />
      ))}
    </div>
  )
}

const serverId = 'studio-runner'
const serverHostId = 'runtime:studio-runner'
const installationId = '2d91e89f-4969-44d1-8df5-aaa1bcf23d6f'
const remoteOffer: BotCreateOfferRecord = {
  ...ledger,
  proposal: {
    ...ledger.proposal,
    destination: { version: 1, label: 'bot-server', installationId },
    agent: 'claude'
  }
}
const detailedRemoteOffer: BotCreateOfferRecord = {
  ...remoteOffer,
  proposal: {
    ...remoteOffer.proposal,
    watches: 'Receipts in the Finance inbox',
    does: 'Adds each charge to the monthly spend sheet',
    reports: 'A Friday summary of spend by category'
  }
}
const remoteBot = makeBot('ledger', 'Ledger', 2000, 'mascot:D1')
const remoteLaunchOffer: BotCreateOfferRecord = {
  ...detailedRemoteOffer,
  proposal: {
    ...detailedRemoteOffer.proposal,
    launch: { model: 'claude-opus-4-8', options: { effort: 'medium' } }
  }
}
const remoteReceipt: BotOfferSourceState = {
  reservation: {
    offer: { botId: atlas.id, offerId: ledger.offerId },
    sourceInstallationId: '4e50e8d6-01ee-41b1-a025-882070d0059e',
    destinationInstallationId: installationId,
    attemptId: '6a8d6ef6-7710-4279-a589-e60c9d3c1729',
    digest: '0'.repeat(64)
  },
  result: { state: 'created', botId: remoteBot.id }
}
const remoteStatus = createCompatibleRuntimeStatusResponse(serverId)
remoteStatus.result.hostDescriptor = { installationId }
remoteStatus.result.capabilities = [
  ...(remoteStatus.result.capabilities ?? []),
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
]

const expand = async (frame: HTMLElement): Promise<void> => {
  const details = frame.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
  if (!details) {
    throw new Error('The seeded offer is missing its Details control')
  }
  details.click()
  await new Promise(requestAnimationFrame)
}

function remoteFixture(
  state: 'ready' | 'offline' | 'created',
  offer: BotCreateOfferRecord = remoteOffer,
  expanded = false,
  width = 360
) {
  const hostState = state === 'offline' ? 'offline' : 'live'
  const createdBots = state === 'created' ? [{ ...remoteBot, launch: offer.proposal.launch }] : []
  return defineFixture({
    width,
    store: {
      runtimeEnvironments: [
        {
          id: serverId,
          name: 'bot-server',
          createdAt: 1,
          updatedAt: 1,
          lastUsedAt: null,
          runtimeId: serverId,
          endpoints: [],
          preferredEndpointId: serverId
        }
      ],
      runtimeStatusByEnvironmentId: new Map([
        [serverId, { checkedAt: 1, status: hostState === 'live' ? remoteStatus.result : null }]
      ])
    },
    setup: () => {
      setBotHostListing({
        hosts: [
          { hostId: 'local', state: 'live' },
          { hostId: serverHostId, state: hostState }
        ],
        updateNeeded: []
      })
      const source =
        state === 'created'
          ? {
              ...atlas,
              acceptedOffers: [
                { offerId: ledger.offerId, botId: remoteReceipt.reservation.attemptId }
              ]
            }
          : atlas
      stubBots([source], undefined, {
        results: {
          'status.get': {
            hostDescriptor: { installationId: remoteReceipt.reservation.sourceInstallationId }
          },
          'pairedServerAsks.servers': { servers: [] },
          'bots.offer.reservation': state === 'created' ? remoteReceipt : null
        }
      })
      publishBots(createdBots, { threadReplies: false, webhooks: undefined }, serverHostId)
      stubServerBots({ [serverId]: createdBots })
      const call = window.api.runtimeEnvironments.call
      window.api.runtimeEnvironments.call = async (request) => {
        if (request.method === 'status.get') {
          return remoteStatus
        }
        if (request.method === 'bots.agentChoices') {
          return {
            id: 'agents',
            ok: true,
            result: { agents: ['claude'], unavailable: {} },
            _meta: { runtimeId: serverId }
          }
        }
        if (request.method === 'pairedServerAsks.servers') {
          return {
            id: 'pairings',
            ok: true,
            result: { servers: [] },
            _meta: { runtimeId: serverId }
          }
        }
        return call(request)
      }
    },
    render: () => <Cards offers={[offer]} />,
    interact: async (frame) => {
      if (state === 'offline') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
        const host = frame.querySelector<HTMLElement>('[tabindex="0"].text-destructive')
        if (!host) {
          throw new Error('The seeded offline offer did not show a host warning')
        }
        host.focus()
        return
      }
      const deadline = Date.now() + 2_000
      while (Date.now() < deadline) {
        const shown =
          state === 'created'
            ? frame.querySelector('button[aria-label="Open Ledger"]')
            : [...frame.querySelectorAll<HTMLButtonElement>('button')].find(
                (button) => button.textContent === 'Create bot' && !button.disabled
              )
        if (shown) {
          if (expanded) {
            await expand(frame)
          }
          return
        }
        await new Promise(requestAnimationFrame)
      }
      throw new Error(`The seeded ${state} offer did not settle`)
    }
  })
}

export const remoteReady = remoteFixture('ready')
export const remoteOffline = remoteFixture('offline')
export const remoteCreated = remoteFixture('created', detailedRemoteOffer)
export const remoteDetailed = remoteFixture('ready', detailedRemoteOffer)
export const remoteDetailedExpanded = remoteFixture('ready', detailedRemoteOffer, true)
export const remoteLaunchCreated = remoteFixture('created', remoteLaunchOffer, false, 420)
export const remoteLaunchPending = remoteFixture('ready', remoteLaunchOffer, false, 420)
export const remoteLaunchNarrow = remoteFixture('created', remoteLaunchOffer, false, 300)

export const localMinimal = defineFixture({
  width: 360,
  setup: stub([atlas]),
  render: () => <Cards offers={[ledger]} />
})

export const offer = defineFixture({
  width: 640,
  setup: stub([atlas]),
  render: () => <Cards offers={[cutter, ledger]} />
})

export const offerOpen = defineFixture({
  width: 640,
  setup: stub([atlas]),
  render: () => <Cards offers={[cutter]} />,
  interact: expand
})

const accepted = { ...atlas, acceptedOffers: [{ offerId: 'offer-cutter', botId: 'cutter' }] }
const cutterBot = makeBot('cutter', 'Cutter', 2000, 'mascot:P3')

// Just created: its first turn hasn't taken the workspaces over yet.
export const created = defineFixture({
  width: 640,
  setup: stub([accepted, cutterBot]),
  render: () => <Cards offers={[cutter]} />
})

// Two of the three are under it now.
export const createdTakingOver = defineFixture({
  width: 640,
  setup: stub([accepted, cutterBot]),
  store: {
    workspaceLineageByChildKey: Object.fromEntries(
      ['w1', 'w2'].map((id) => [
        `worktree:${id}`,
        {
          childWorkspaceKey: `worktree:${id}`,
          childInstanceId: null,
          parentWorkspaceKey: `folder:${cutterBot.folderWorkspaceId}`,
          parentInstanceId: null,
          origin: 'orchestration' as const,
          capture: { source: 'orchestration-context' as const, confidence: 'explicit' as const },
          createdAt: 3000
        }
      ])
    )
  },
  render: () => <Cards offers={[cutter]} />
})

export const nameTaken = defineFixture({
  width: 640,
  setup: stub([atlas, makeBot('scout', 'Scout', 10, 'mascot:H1')]),
  render: () => <Cards offers={[scout]} />
})

export const offerPhone = defineFixture({
  width: 380,
  setup: stub([atlas]),
  render: () => <Cards offers={[cutter]} />
})

export const offerOpenPhone = defineFixture({
  width: 380,
  setup: stub([atlas]),
  render: () => <Cards offers={[cutter]} />,
  interact: expand
})

// Edit: New bot, prefilled from the card.
export const edit = defineFixture({
  width: 720,
  setup: stub([atlas]),
  render: () => (
    <div className="h-[760px] bg-background">
      <NewBotDialog
        open
        onOpenChange={() => {}}
        proposal={cutter.proposal}
        origin="From Release coordinator, proposed by Atlas"
      />
    </div>
  )
})

export const editPhone = defineFixture({
  width: 390,
  setup: stub([atlas]),
  render: () => (
    <div className="h-[820px] bg-background">
      <NewBotDialog
        open
        onOpenChange={() => {}}
        proposal={cutter.proposal}
        origin="From Release coordinator, proposed by Atlas"
      />
    </div>
  )
})
