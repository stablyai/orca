import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useEffect, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import type { BotCreateOfferRecord } from '../../../../../../src/shared/bots/bot-proposal'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { publishHostBots } from '../../../../bots/host-bot-store'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileBotCreateOfferCard } from './MobileBotCreateOfferCard'
import {
  MobileBotCardHostContext,
  type MobileBotCardHost,
  type MobileBotCardRemoteDestination
} from './mobile-bot-card-host'

const { routeCapabilities } = vi.hoisted(() => ({
  routeCapabilities: new Set<string>()
}))

vi.mock('../../../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: (capability: string) => routeCapabilities.has(capability)
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('../../../../bots/MobileNewBotPickers', () => ({
  useNewBotAgentChoices: (
    client:
      | Parameters<typeof import('../../../../bots/new-bot-host-reads').readOfferAgentChoices>[0]
      | null,
    read: (
      client: Parameters<
        typeof import('../../../../bots/new-bot-host-reads').readOfferAgentChoices
      >[0]
    ) => Promise<unknown>
  ) => {
    const [answer, setAnswer] = useState<{ client: unknown; choices: unknown } | null>(null)
    useEffect(() => {
      if (!client) {
        return
      }
      let live = true
      void read(client).then((choices) => {
        if (live) {
          setAnswer({ client, choices })
        }
      })
      return () => {
        live = false
      }
    }, [client, read])
    return answer && answer.client === client ? answer.choices : null
  }
}))
vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../../../bots/MobileBotAvatar', () => ({
  MobileBotAvatar: 'MobileBotAvatar'
}))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({
  MobileAgentIcon: 'MobileAgentIcon'
}))

const DEST_INSTALLATION_ID = '7c2beebf-b9a1-464b-b813-60b1ef0dc46e'
const SOURCE_INSTALLATION_ID = '11111111-1111-4111-8111-111111111111'
const ATTEMPT_ID = '22222222-2222-4222-8222-222222222222'
const DIGEST = 'a'.repeat(64)

const proposerBot: PhoneBot = {
  id: 'bot-central',
  name: 'Central Command',
  folder: 'central-command',
  folderWorkspaceId: 'fw-central',
  avatar: null,
  avatarColor: undefined,
  avatarOutfit: undefined,
  paused: false,
  agent: 'antigravity',
  permissionMode: undefined,
  launch: undefined,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  slackApps: undefined,
  linear: null,
  linearWorkspaces: undefined,
  github: null,
  google: undefined,
  lookAround: undefined,
  tidyUp: undefined,
  skillProjects: undefined,
  itemsStale: undefined,
  cancelledWaits: undefined,
  chatSessionId: 'chat-1',
  chatStartedAt: undefined,
  offerAnswers: undefined,
  acceptedOffers: undefined,
  shareViewer: undefined,
  sharedFrom: undefined,
  createdAt: 1,
  updatedAt: 1
}

const remoteOffer: BotCreateOfferRecord = {
  botId: proposerBot.id,
  offerId: 'offer-multica',
  offeredAt: 1797522715035,
  proposal: {
    name: 'Multica Coordinator',
    purpose: 'Coordinate Multica workspace, issues, and runs.',
    agent: 'antigravity',
    launch: { model: 'gemini-4-neon' },
    mascot: 'T1',
    destination: {
      version: 1,
      installationId: DEST_INSTALLATION_ID,
      label: 'orca-ha'
    }
  }
}

const localOffer: BotCreateOfferRecord = {
  botId: proposerBot.id,
  offerId: 'offer-local',
  offeredAt: 1797522715035,
  proposal: {
    name: 'Local Helper',
    purpose: 'Help locally on Mac Studio.',
    agent: 'antigravity'
  }
}

let tree: ReactTestRenderer | null = null
beforeEach(() => {
  routeCapabilities.clear()
  routeCapabilities.add(BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY)
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

function mountCard(options: {
  offer: BotCreateOfferRecord
  cardId: string
  destination?: MobileBotCardRemoteDestination | null
}) {
  const sourceClient = createFakeRpcClient()
  publishHostBots('paired:local', { bots: [proposerBot], hideBotCreated: false })
  if (options.destination) {
    publishHostBots(options.destination.hostKey, { bots: [], hideBotCreated: false })
  }
  const host: MobileBotCardHost = {
    client: sourceClient,
    hostKey: 'paired:local',
    pairedHostId: 'paired',
    hostLabel: 'Mac Studio',
    openBotChat: () => {},
    openBotHome: () => {},
    editOffer: () => {},
    resolveRemoteDestination: () => options.destination ?? null
  }
  act(() => {
    tree = create(
      createElement(
        MobileBotCardHostContext.Provider,
        { value: host },
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(MobileBotCreateOfferCard, {
            offer: options.offer,
            cardId: options.cardId,
            fallback: 'fallback text',
            fontScale: 1
          })
        )
      )
    )
  })
  return sourceClient
}

const pill = (label: string) =>
  tree!.root.findAll(
    (node) => node.props.label === label && typeof node.props.onPress === 'function'
  )[0]

const treeText = () => JSON.stringify(tree!.toJSON())

describe('MobileBotCreateOfferCard', () => {
  it('renders Edit and Create bot buttons on a remote-destination offer and settles reserve -> create -> settle', async () => {
    const destClient = createFakeRpcClient()
    const destination: MobileBotCardRemoteDestination = {
      executionHost: 'runtime:orca-ha',
      hostKey: 'paired:runtime:orca-ha',
      label: 'orca-ha',
      client: destClient,
      openBotHome: vi.fn()
    }
    const sourceClient = mountCard({ offer: remoteOffer, cardId: 'remote-1', destination })

    // Resolve initial reservation check (null = open) and destination agentChoices.
    const reservationReq = sourceClient.requests.find((r) => r.method === 'bots.offer.reservation')
    expect(reservationReq).toBeDefined()
    reservationReq!.resolve({ id: 'r1', ok: true, result: null })

    const choicesReq = destClient.requests.find((r) => r.method === 'bots.agentChoices')
    expect(choicesReq).toBeDefined()
    choicesReq!.resolve({ id: 'c1', ok: true, result: { agents: ['antigravity', 'claude'] } })
    await flush()

    const editBtn = pill('Edit')
    const createBtn = pill('Create bot')
    expect(editBtn).toBeDefined()
    expect(createBtn).toBeDefined()
    expect(createBtn.props.disabled).toBe(false)

    // Tap Create bot -> reserve on source -> create on destination -> settle on source.
    act(() => {
      createBtn.props.onPress()
    })
    await flush()

    const reserveReq = sourceClient.requests.find((r) => r.method === 'bots.offer.reserve')
    expect(reserveReq).toBeDefined()
    const reservation = {
      offer: { botId: proposerBot.id, offerId: remoteOffer.offerId },
      sourceInstallationId: SOURCE_INSTALLATION_ID,
      destinationInstallationId: DEST_INSTALLATION_ID,
      attemptId: ATTEMPT_ID,
      digest: DIGEST
    }
    reserveReq!.resolve({ id: 'r2', ok: true, result: { reservation } })
    await flush()

    const createReq = destClient.requests.find((r) => r.method === 'bots.offer.create')
    expect(createReq).toBeDefined()
    const receipt = { reservation, result: { state: 'created', botId: 'bot-multica-1' } }
    createReq!.resolve({ id: 'c2', ok: true, result: receipt })
    await flush()

    const settleReq = sourceClient.requests.find((r) => r.method === 'bots.offer.settle')
    expect(settleReq).toBeDefined()
    settleReq!.resolve({
      id: 'r3',
      ok: true,
      result: { reservation, result: { state: 'created', botId: 'bot-multica-1' } }
    })
    await flush()

    expect(treeText()).toContain('Created')
    expect(pill('Create bot')).toBeUndefined()
  })

  it('keeps Create bot visible when reservation read fails with not available to mobile clients', async () => {
    const destClient = createFakeRpcClient()
    const destination: MobileBotCardRemoteDestination = {
      executionHost: 'runtime:orca-ha',
      hostKey: 'paired:runtime:orca-ha',
      label: 'orca-ha',
      client: destClient,
      openBotHome: vi.fn()
    }
    const sourceClient = mountCard({
      offer: remoteOffer,
      cardId: 'remote-legacy-allowlist',
      destination
    })

    const reservationReq = sourceClient.requests.find((r) => r.method === 'bots.offer.reservation')
    reservationReq!.resolve({
      id: 'r1',
      ok: false,
      error: {
        code: 'not_permitted',
        message: "Method 'bots.offer.reservation' is not available to mobile clients"
      }
    })
    const choicesReq = destClient.requests.find((r) => r.method === 'bots.agentChoices')
    choicesReq!.resolve({ id: 'c1', ok: true, result: { agents: ['antigravity'] } })
    await flush()

    const createBtn = pill('Create bot')
    expect(createBtn).toBeDefined()
    expect(createBtn.props.disabled).toBe(false)
  })

  it('disables Create bot and shows unreachable warning when remote destination is offline', async () => {
    const sourceClient = mountCard({
      offer: remoteOffer,
      cardId: 'remote-offline',
      destination: null
    })
    const reservationReq = sourceClient.requests.find((r) => r.method === 'bots.offer.reservation')
    reservationReq?.resolve({ id: 'r1', ok: true, result: null })
    await flush()

    const createBtn = pill('Create bot')
    expect(createBtn).toBeDefined()
    expect(createBtn.props.disabled).toBe(true)
    expect(treeText()).toContain('Can’t reach orca-ha')
  })

  it('falls back to desktop-only card when proposing host lacks remote offer accept capability', async () => {
    routeCapabilities.clear()
    mountCard({ offer: remoteOffer, cardId: 'remote-no-cap', destination: null })
    await flush()

    expect(pill('Create bot')).toBeUndefined()
    expect(treeText()).toContain('Update the proposing server and open this chat on desktop.')
  })

  it('still renders Edit and Create bot for same-host offers', async () => {
    const sourceClient = mountCard({ offer: localOffer, cardId: 'local-1' })
    const choicesReq = sourceClient.requests.find((r) => r.method === 'bots.agentChoices')
    choicesReq?.resolve({ id: 'c1', ok: true, result: { agents: ['antigravity'] } })
    await flush()

    const createBtn = pill('Create bot')
    expect(pill('Edit')).toBeDefined()
    expect(createBtn).toBeDefined()
    expect(createBtn.props.disabled).toBe(false)
  })
})
