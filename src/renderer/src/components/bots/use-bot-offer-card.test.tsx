// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import type { BotCreateOfferRecord } from '../../../../shared/bots/bot-proposal'
import { useBotOfferCard } from './use-bot-offer-card'
import type { BotOfferRoute } from './bot-offer-acceptance'
import type * as BotOfferAcceptanceModule from './bot-offer-acceptance'

import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import type {
  BotOfferKey,
  BotOfferSourceState
} from '../../../../shared/rpc-contract/bot-remote-offer-params'

const acceptBotOfferMock = vi.fn<
  (
    source: BotOfferRoute,
    target: BotOfferRoute,
    offer: BotOfferKey,
    params: BotCreateParams
  ) => Promise<BotOfferSourceState | null>
>(async () => null)

const readCreatedOfferBotMock = vi.fn(async () => null)
const notifySkippedMock = vi.fn()

const localRoute: BotOfferRoute = {
  hostId: 'local',
  label: 'This computer',
  installationId: 'install-local'
}
const remoteRoute: BotOfferRoute = {
  hostId: 'runtime:remote',
  label: 'Remote',
  installationId: 'install-remote'
}
const reservation = {
  offer: { botId: 'bot-1', offerId: 'offer-1' },
  destinationInstallationId: 'install-remote',
  sourceInstallationId: 'install-local',
  attemptId: '00000000-0000-4000-8000-000000000000',
  digest: 'a'.repeat(64)
}

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: { runtimeEnvironments: [] }) => unknown) =>
    selector({ runtimeEnvironments: [] })
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeStatusByEnvironmentId: () => new Map()
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback?: string) => fallback ?? key
}))
vi.mock('@/lib/bot-catalog', () => ({
  createBot: vi.fn(async () => null),
  openBotHomeTabById: vi.fn(async () => true)
}))
vi.mock('@/lib/bot-host-status', () => ({ botHostHas: () => false }))
vi.mock('@/lib/bot-squad-assignment-notice', () => ({
  notifyBotSquadAssignmentSkipped: (...args: [string]) => notifySkippedMock(...args)
}))
vi.mock('./use-paired-server-client-mentions', () => ({
  useOwnInstallation: () => 'install-local'
}))
vi.mock('./bot-offer-acceptance', async (importOriginal) => {
  const original = await importOriginal<typeof BotOfferAcceptanceModule>()
  return {
    ...original,
    botOfferRoutes: () => [localRoute, remoteRoute],
    readBotOfferAcceptance: vi.fn(async () => null),
    readCreatedOfferBot: (...args: Parameters<typeof readCreatedOfferBotMock>) =>
      readCreatedOfferBotMock(...args),
    acceptBotOffer: (...args: Parameters<typeof acceptBotOfferMock>) => acceptBotOfferMock(...args)
  }
})

const squadOffer = (): BotCreateOfferRecord => ({
  botId: 'bot-1',
  offerId: 'offer-1',
  offeredAt: 1,
  proposal: {
    name: 'Squad bot',
    purpose: 'Reviews designs.',
    squadId: 'sq-1',
    destination: { version: 1, installationId: 'install-remote', label: 'Remote' }
  }
})

const params = (): BotCreateParams => ({ name: 'Squad bot', agent: 'codex', squadId: 'sq-1' })

function renderCard() {
  const setEditing = vi.fn()
  const { result } = renderHook(() =>
    useBotOfferCard({
      offer: squadOffer(),
      proposer: makeTestBot({ hostId: 'local' }),
      bots: [],
      legacyState: { kind: 'open' },
      editing: false,
      setEditing,
      creating: [false, vi.fn(), () => false]
    })
  )
  return { result, setEditing }
}

describe('useBotOfferCard accept', () => {
  beforeEach(() => {
    acceptBotOfferMock.mockReset()
    acceptBotOfferMock.mockResolvedValue(null)
    readCreatedOfferBotMock.mockReset()
    readCreatedOfferBotMock.mockResolvedValue(null)
    notifySkippedMock.mockClear()
  })

  it('warns once after a confirmed cross-host accept even when the bot cannot be read', async () => {
    acceptBotOfferMock.mockResolvedValueOnce({
      reservation,
      result: { state: 'created', botId: 'bot-remote-1' }
    })
    const { result } = renderCard()
    await waitFor(() => expect(result.current.createBlocked).toBe(false))
    let made: Bot | null = null
    await act(async () => {
      made = await result.current.accept()
    })
    expect(acceptBotOfferMock).toHaveBeenCalledTimes(1)
    const passed = acceptBotOfferMock.mock.calls[0]?.[3]
    expect(passed?.squadId).toBeUndefined()
    expect(passed).not.toHaveProperty('squadId')
    expect(acceptBotOfferMock.mock.calls[0]?.[1]?.hostId).not.toBe('local')
    expect(readCreatedOfferBotMock).toHaveBeenCalledTimes(1)
    expect(made).toBeNull() // cannot hydrate the Bot
    expect(notifySkippedMock).toHaveBeenCalledTimes(1)
    expect(notifySkippedMock).toHaveBeenCalledWith('ui_unavailable')
  })

  it('warns once from the dialog submit path when remote creation succeeds but the bot cannot be read', async () => {
    acceptBotOfferMock.mockResolvedValueOnce({
      reservation,
      result: { state: 'created', botId: 'bot-remote-2' }
    })
    readCreatedOfferBotMock.mockRejectedValueOnce(new Error('host went away'))
    const { result } = renderCard()
    await act(async () => {
      await result.current.dialog.submit(remoteRoute, params())
    })
    expect(acceptBotOfferMock.mock.calls[0]?.[3]).not.toHaveProperty('squadId')
    expect(readCreatedOfferBotMock).toHaveBeenCalledTimes(1)
    expect(notifySkippedMock).toHaveBeenCalledTimes(1)
    expect(notifySkippedMock).toHaveBeenCalledWith('ui_unavailable')
  })

  it('stays silent when remote creation did not succeed', async () => {
    acceptBotOfferMock.mockResolvedValueOnce({ reservation })
    const { result } = renderCard()
    await act(async () => {
      await result.current.accept()
    })
    expect(notifySkippedMock).not.toHaveBeenCalled()
  })

  it('stays silent when accepting rejects', async () => {
    acceptBotOfferMock.mockRejectedValueOnce(new Error('destination changed'))
    const { result } = renderCard()
    await act(async () => {
      await expect(result.current.accept()).rejects.toThrow('destination changed')
    })
    expect(notifySkippedMock).not.toHaveBeenCalled()
  })
})
