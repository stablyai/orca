// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotCreateOfferRecord } from '../../../../shared/bots/bot-proposal'
import { useBotOfferCard } from './use-bot-offer-card'
import type { BotOfferRoute } from './bot-offer-acceptance'
import type * as BotOfferAcceptanceModule from './bot-offer-acceptance'

import type { BotCreateParams } from '../../../../shared/rpc-contract/bots-params'
import type { BotOfferKey } from '../../../../shared/rpc-contract/bot-remote-offer-params'

const acceptBotOfferMock = vi.fn<
  (
    source: BotOfferRoute,
    target: BotOfferRoute,
    offer: BotOfferKey,
    params: BotCreateParams
  ) => Promise<null>
>(async () => null)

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
vi.mock('./use-paired-server-client-mentions', () => ({
  useOwnInstallation: () => 'install-local'
}))
vi.mock('./bot-offer-acceptance', async (importOriginal) => {
  const original = await importOriginal<typeof BotOfferAcceptanceModule>()
  return {
    ...original,
    botOfferRoutes: () => [localRoute, remoteRoute],
    readBotOfferAcceptance: vi.fn(async () => null),
    acceptBotOffer: (...args: Parameters<typeof acceptBotOfferMock>) => acceptBotOfferMock(...args)
  }
})

describe('useBotOfferCard accept', () => {
  beforeEach(() => acceptBotOfferMock.mockClear())

  it('drops squadId when accepting an offer that switches to another host', async () => {
    const proposer = makeTestBot({ hostId: 'local' })
    const offer: BotCreateOfferRecord = {
      botId: proposer.id,
      offerId: 'offer-1',
      offeredAt: 1,
      proposal: {
        name: 'Squad bot',
        purpose: 'Reviews designs.',
        squadId: 'sq-1',
        destination: { version: 1, installationId: 'install-remote', label: 'Remote' }
      }
    }
    const setCreating = vi.fn()
    const { result } = renderHook(() =>
      useBotOfferCard({
        offer,
        proposer,
        bots: [],
        legacyState: { kind: 'open' },
        editing: false,
        setEditing: vi.fn(),
        creating: [false, setCreating, () => false]
      })
    )
    await waitFor(() => expect(result.current.createBlocked).toBe(false))
    await act(async () => {
      await result.current.accept()
    })
    expect(acceptBotOfferMock).toHaveBeenCalledTimes(1)
    const params = acceptBotOfferMock.mock.calls[0]?.[3]
    expect(params?.squadId).toBeUndefined()
    expect(params).not.toHaveProperty('squadId')
    const target = acceptBotOfferMock.mock.calls[0]?.[1]
    expect(target?.hostId).not.toBe(proposer.hostId)
  })
})
