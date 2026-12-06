// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useSyncExternalStore } from 'react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  BOTS_CREATE_RUNTIME_CAPABILITY,
  BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY,
  BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../shared/bot-types'
import {
  withBotOfferAnswer,
  type BotOfferAnswer,
  type BotOfferAnswerUpdate
} from '../../../../shared/bots/bot-offer-answers'
import type { BotCreateOfferRecord } from '../../../../shared/bots/bot-proposal'
import type { BotOfferSourceState } from '../../../../shared/rpc-contract/bot-remote-offer-params'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase
} from '../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import {
  NativeChatBotKickoffContext,
  type NativeChatBotKickoffView
} from './native-chat-bot-kickoff-view'
import '../bots/NewBotDialog'
import { NativeChatBotCreateOfferCard } from './NativeChatBotCreateOfferCard'

const catalog = vi.hoisted(() => {
  type CatalogBot = {
    hostId: string
    id: string
    name: string
    agent: string
    offerAnswers?: BotOfferAnswer[]
    shareViewer?: Bot['shareViewer']
  }
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }
  const state: {
    source: CatalogBot
    localCollision: CatalogBot
    open: ReturnType<typeof vi.fn<(_ref: unknown, _options?: unknown) => Promise<boolean>>>
    refresh: ReturnType<typeof vi.fn<() => Promise<undefined>>>
    updates: BotOfferAnswerUpdate[]
    subscribe: (listener: () => void) => () => void
    setSource: (next: CatalogBot) => void
    notify: () => void
  } = {
    source: { hostId: 'local', id: 'source', name: 'Atlas', agent: 'claude' },
    localCollision: {
      hostId: 'local',
      id: 'created',
      name: 'Ledger',
      agent: 'claude'
    },
    open: vi.fn(async (_ref: unknown, _options?: unknown) => true),
    refresh: vi.fn(async () => undefined),
    updates: [],
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    setSource: (next: CatalogBot) => {
      state.source = next
      notify()
    },
    notify
  }
  return state
})
vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => {
    const source = useSyncExternalStore(catalog.subscribe, () => catalog.source)
    return [source, catalog.localCollision]
  },
  useCardBot: () => {
    const bot = useSyncExternalStore(catalog.subscribe, () => catalog.source)
    return { bot, ref: { hostId: bot.hostId, id: bot.id } }
  },
  useHostBots: () => [],
  readHostBots: (hostId: string) =>
    hostId === 'runtime:studio' ? [{ ...catalog.localCollision, hostId }] : [],
  refreshBotHost: catalog.refresh,
  openBotHomeTabById: catalog.open,
  openBotHomeTab: catalog.open,
  updateBot: async (_ref: unknown, updates: { offerAnswer?: BotOfferAnswerUpdate }) => {
    if (updates.offerAnswer) {
      catalog.updates.push(updates.offerAnswer)
      catalog.setSource({
        ...catalog.source,
        offerAnswers: withBotOfferAnswer(catalog.source.offerAnswers, updates.offerAnswer)
      })
    }
    return catalog.source
  }
}))

const localInstallationId = 'a1111111-b111-4111-8111-111111111111'
const installationId = 'a2222222-b222-4222-8222-222222222222'
const key = { botId: 'source', offerId: 'offer' }
const offer: BotCreateOfferRecord = {
  ...key,
  offeredAt: 1,
  proposal: {
    name: 'Ledger',
    purpose: 'Reconcile the fixtures.',
    agent: 'claude',
    destination: { version: 1, installationId, label: 'Studio server' }
  }
}
const reservation = {
  offer: key,
  sourceInstallationId: localInstallationId,
  destinationInstallationId: installationId,
  attemptId: 'a3333333-b333-4333-8333-333333333333',
  digest: '0'.repeat(64)
}
const receipt = {
  reservation,
  result: { state: 'created', botId: 'created' }
} satisfies BotOfferSourceState
const environment = {
  id: 'studio',
  name: 'Studio server',
  createdAt: 1,
  updatedAt: 1,
  lastUsedAt: null,
  runtimeId: 'studio-runtime',
  endpoints: [],
  preferredEndpointId: 'studio'
}
const originalApi: unknown = window.api
const originalStore = useAppStore.getState()
let calls: { host: string; method: string; params: unknown }[]
let sourceState: BotOfferSourceState | null
let beforeCreate: Promise<void>

// `older` lacks offer acceptance; `updatePhase` is its server-update entry, absent when unchecked.
function setHost(
  mode: 'ready' | 'offline' | 'older' | 'replaced',
  updatePhase?: RemoteServerUpdatePhase
) {
  const status = createCompatibleRuntimeStatusResponse(environment.runtimeId).result
  status.hostDescriptor = {
    installationId: mode === 'replaced' ? localInstallationId : installationId
  }
  status.capabilities = [
    ...(status.capabilities ?? []),
    BOTS_CREATE_RUNTIME_CAPABILITY,
    BOTS_OFFER_ANSWER_RUNTIME_CAPABILITY,
    BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
  ].filter(
    (capability) => mode !== 'older' || capability !== BOTS_REMOTE_OFFER_ACCEPT_RUNTIME_CAPABILITY
  )
  const update: RemoteServerUpdateEntry = {
    environmentId: environment.id,
    name: environment.name,
    phase: updatePhase ?? 'available',
    currentVersion: '1.4.270',
    targetVersion: '1.4.281',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null
  }
  useAppStore.setState({
    remoteServerUpdates: new Map(updatePhase ? [[environment.id, update]] : []),
    runtimeEnvironments: [environment],
    runtimeStatusByEnvironmentId: new Map([
      [environment.id, { status: mode === 'offline' ? null : status, checkedAt: 1 }]
    ])
  })
  replaceRuntimeEnvironmentRevisions([environment])
  return status
}

beforeEach(() => {
  const status = setHost('ready')
  calls = []
  sourceState = null
  beforeCreate = Promise.resolve()
  const answer = async (host: string, { method, params }: { method: string; params?: unknown }) => {
    calls.push({ host, method, params })
    let result: unknown
    switch (`${host}:${method}`) {
      case 'local:status.get':
        result = { hostDescriptor: { installationId: localInstallationId } }
        break
      case 'studio:status.get':
        result = status
        break
      case 'studio:agentSession.agents':
        result = { agents: [] }
        break
      case 'studio:bots.agentChoices':
        result = {
          agents: ['claude'],
          offer: { botsEnabled: true, accountReady: true, nameTaken: false }
        }
        break
      case 'local:bots.offer.reservation':
        result = sourceState
        break
      case 'local:bots.offer.reserve':
        sourceState = { reservation }
        result = sourceState
        break
      case 'studio:bots.offer.create':
        await beforeCreate
        result = receipt
        break
      case 'studio:bots.offer.lookup':
        result = receipt
        break
      case 'local:bots.offer.settle':
        sourceState = receipt
        result = sourceState
        break
      case 'local:bots.offer.answer':
        result = { sent: true }
        break
      default:
        throw new Error(`Unexpected call ${host}:${method}`)
    }
    return { id: method, ok: true, result, _meta: { runtimeId: environment.runtimeId } }
  }
  Reflect.set(window, 'api', {
    runtime: { call: (request: { method: string; params: unknown }) => answer('local', request) },
    runtimeEnvironments: {
      call: (request: { method: string; params: unknown }) => answer('studio', request)
    }
  })
})

afterEach(() => {
  cleanup()
  Reflect.set(window, 'api', originalApi)
  useAppStore.setState(originalStore)
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeCompatibilityCache()
  catalog.open.mockClear()
  catalog.updates.length = 0
  catalog.setSource({ hostId: 'local', id: 'source', name: 'Atlas', agent: 'claude' })
})

function kickoffContext(sessionId: string): NativeChatBotKickoffView {
  return {
    live: false,
    bot: null,
    sessionId,
    firstScreen: null,
    firstKickoffId: null,
    send: async () => true,
    sendBlockedReason: () => undefined
  }
}

function card(input?: BotCreateOfferRecord | string) {
  const record = typeof input === 'object' ? input : offer
  const sessionId = typeof input === 'string' ? input : undefined
  const content = (
    <TooltipProvider>
      <NativeChatBotCreateOfferCard offer={record} messageId="card" fallback="A bot offer" />
    </TooltipProvider>
  )
  const kickoff = sessionId ? kickoffContext(sessionId) : null
  return render(
    kickoff ? (
      <NativeChatBotKickoffContext.Provider value={kickoff}>
        {content}
      </NativeChatBotKickoffContext.Provider>
    ) : (
      content
    )
  )
}

it('keeps the full purpose readable on a local offer without any details', () => {
  const purpose = 'Reconciles expenses against receipts and reviews mismatches at month end.'
  const { container } = card({ ...offer, proposal: { name: 'Finch', purpose } })
  expect(screen.getByText(purpose)).toBeTruthy()
  expect(screen.queryByText(/^Runs on/)).toBeNull()
  expect(container.querySelector('[aria-expanded], dl')).toBeNull()
})

it('only shows a detailed offer’s facts while Details is expanded', async () => {
  const user = userEvent.setup()
  const watches = 'Receipts in the Finance inbox'
  card({ ...offer, proposal: { ...offer.proposal, watches } })
  const details = screen.getByRole('button', { name: 'Details of Ledger' })
  expect(details.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(watches)).toBeNull()
  await user.click(details)
  expect(details.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(watches)).toBeTruthy()
  await user.click(details)
  expect(details.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText(watches)).toBeNull()
})

it('opens the prefilled edit dialog from the header pencil by keyboard', async () => {
  const user = userEvent.setup()
  card()
  const edit = screen.getByRole('button', { name: 'Edit' })
  expect(edit.textContent).toBe('')
  expect(screen.getByText('New bot').parentElement?.contains(edit)).toBe(true)
  await user.tab()
  expect(document.activeElement).toBe(edit)
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('dialog', { name: 'New bot' })).toBeTruthy()
  expect(screen.getByDisplayValue('Ledger')).toBeTruthy()
})

it('does not create an offer when Edit wins the same-frame race', async () => {
  card()
  const edit = screen.getByRole<HTMLButtonElement>('button', { name: 'Edit' })
  const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create bot' })
  await waitFor(() => expect(create.disabled).toBe(false))
  await act(async () => {
    edit.click()
    create.click()
  })
  await screen.findByRole('dialog', { name: 'New bot' })
  expect(calls.some(({ method }) => method === 'bots.offer.reserve')).toBe(false)
})

it('keeps Edit and Create from racing, and reopens by the destination receipt even with a local ID and name collision', async () => {
  const createWait = Promise.withResolvers<void>()
  beforeCreate = createWait.promise
  const first = card()
  const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create bot' })
  await waitFor(() => expect(create.disabled).toBe(false))
  expect(screen.queryByRole('button', { name: 'Details of Ledger' })).toBeNull()
  expect(screen.getByRole('img', { name: 'Claude' }).parentElement?.textContent).toBe('Ledger')
  const host = screen.getByText('Runs on Studio server').parentElement
  expect(host?.querySelector('.lucide-server')).not.toBeNull()
  expect(host?.className).not.toContain('text-destructive')
  act(() => {
    create.click()
    create.click()
    screen.getByRole('button', { name: 'Edit' }).click()
  })
  await waitFor(() => expect(calls.some(({ method }) => method === 'bots.offer.create')).toBe(true))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls.filter(({ method }) => method === 'bots.offer.reserve')).toHaveLength(1)
  createWait.resolve()
  expect((await screen.findByRole('button', { name: 'Open Ledger' })).textContent).toBe('Open')
  expect(screen.getByText('Created')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(screen.queryByRole('img', { name: 'Claude' })).toBeNull()
  first.unmount()
  card()
  fireEvent.click(await screen.findByRole('button', { name: 'Open Ledger' }))
  await waitFor(() => expect(catalog.open).toHaveBeenCalled())
  expect(catalog.open.mock.calls[0]?.[0]).toMatchObject({ hostId: 'runtime:studio', id: 'created' })
  expect(catalog.open.mock.calls[0]?.[1]).toMatchObject({
    rpc: { expectedEnvironmentRuntimeId: environment.runtimeId }
  })
  expect(
    calls
      .filter(
        ({ method }) => method.startsWith('bots.offer.') && method !== 'bots.offer.reservation'
      )
      .map(({ host, method }) => [host, method])
  ).toEqual([
    ['local', 'bots.offer.reserve'],
    ['studio', 'bots.offer.create'],
    ['local', 'bots.offer.settle']
  ])
  expect(
    calls
      .filter(({ method }) => method === 'bots.agentChoices')
      .every(({ host }) => host === 'studio')
  ).toBe(true)
})

const unreachable = 'Can’t reach Studio server'
const update = 'Update Orca on Studio server'
const notYet = 'Orca on Studio server can’t create this bot yet'
it.each([
  ['offline', undefined, unreachable],
  ['replaced', undefined, unreachable],
  ['older', undefined, notYet],
  ['older', 'manual', notYet],
  ['older', 'downloading', notYet],
  ['older', 'available', update],
  ['older', 'failed', update]
] as const)(
  'refuses an %s target (update %s) before any write',
  async (mode, updatePhase, hint) => {
    setHost(mode, updatePhase)
    card()
    await waitFor(() =>
      expect(calls.some(({ method }) => method === 'bots.offer.reservation')).toBe(true)
    )
    const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create bot' })
    expect(create.disabled).toBe(true)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Edit' }).disabled).toBe(false)
    expect(screen.queryByRole('img', { name: 'Claude' })).toBeNull()
    // The host row itself turns red and slashed, and says why.
    const host = screen.getByText('Runs on Studio server').parentElement
    expect(host?.className).toContain('text-destructive')
    expect(host?.querySelector('.lucide-server-off')).not.toBeNull()
    expect(host?.textContent).toContain(hint)
    fireEvent.click(create)
    expect(
      calls.some(
        ({ method }) => method.startsWith('bots.create') || method === 'bots.offer.reserve'
      )
    ).toBe(false)
  }
)

it('settles a reservation left pending from the destination receipt instead of creating again', async () => {
  sourceState = { reservation }
  card()
  fireEvent.click(await screen.findByRole('button', { name: 'Check creation' }))
  await screen.findByRole('button', { name: 'Open Ledger' })
  expect(
    calls
      .filter(
        ({ method }) => method.startsWith('bots.offer.') && method !== 'bots.offer.reservation'
      )
      .map(({ host, method }) => [host, method])
  ).toEqual([
    ['studio', 'bots.offer.lookup'],
    ['local', 'bots.offer.settle']
  ])
  expect(
    calls.some(({ method }) => method === 'bots.offer.create' || method === 'bots.create')
  ).toBe(false)
})

it('shows the owner Create bot and Edit without Not now', async () => {
  card('owner-home')
  const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create bot' })
  await waitFor(() => expect(create.disabled).toBe(false))
  expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
})

it('shows a teammate only Not now, hides create actions, and records their decline', async () => {
  catalog.setSource({
    hostId: 'local',
    id: 'source',
    name: 'Atlas',
    agent: 'claude',
    shareViewer: { accountId: 'acct-mate', ownerName: 'Sam', teammates: [] }
  })
  card('mate-home')

  const decline = screen.getByRole('button', { name: 'Not now' })
  expect(screen.queryByRole('button', { name: 'Create bot' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Check creation' })).toBeNull()
  expect(
    calls.some(
      ({ method }) => method === 'bots.offer.reservation' || method === 'bots.agentChoices'
    )
  ).toBe(false)

  fireEvent.click(decline)

  await waitFor(() => expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull())
  expect(catalog.updates).toEqual([{ cardId: 'card', dismissed: true, claim: true }])
  expect(calls.filter(({ method }) => method === 'bots.offer.answer')).toEqual([
    {
      host: 'local',
      method: 'bots.offer.answer',
      params: { botId: 'source', sessionId: 'mate-home', text: 'Dismiss' }
    }
  ])
})
