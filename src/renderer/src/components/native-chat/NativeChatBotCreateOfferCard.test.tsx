// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import type { BotCreateOffer } from '../../../../shared/bots/bot-proposal'
import { NativeChatBotCreateOfferCard } from './NativeChatBotCreateOfferCard'

const { catalog } = vi.hoisted(() => ({
  catalog: { bots: [] as Bot[] }
}))

vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => catalog.bots,
  createBot: vi.fn(async () => {}),
  openBotHomeTabById: vi.fn(async () => {})
}))

vi.mock('@/lib/bot-host-status', () => ({
  botHostHas: () => true
}))

function makeBot(id: string, name: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const offer: BotCreateOffer = {
  botId: 'atlas',
  offerId: 'offer-cutter',
  offeredAt: 1000,
  proposal: {
    name: 'Cutter',
    purpose: 'Tracks release blockers.'
  }
}

afterEach(() => {
  cleanup()
  catalog.bots = []
})

describe('NativeChatBotCreateOfferCard', () => {
  it('offers Edit and Create bot with no Not now button, even with legacy dismissed offerAnswers', () => {
    catalog.bots = [
      makeBot('atlas', 'Atlas', {
        offerAnswers: [{ cardId: 'bot-create-offer:offer-cutter', dismissed: true }]
      })
    ]

    render(
      <TooltipProvider>
        <NativeChatBotCreateOfferCard
          offer={offer}
          messageId="bot-create-offer:offer-cutter"
          fallback="fallback"
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Edit' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Create bot' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
  })

  it('offers Rename with no Not now button when the proposed name is already taken', () => {
    catalog.bots = [makeBot('atlas', 'Atlas'), makeBot('cutter', 'Cutter')]

    render(
      <TooltipProvider>
        <NativeChatBotCreateOfferCard
          offer={offer}
          messageId="bot-create-offer:offer-cutter"
          fallback="fallback"
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Rename' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Create bot' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
  })
})
