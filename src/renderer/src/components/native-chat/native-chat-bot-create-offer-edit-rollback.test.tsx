// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../shared/bot-types'
import type { BotCreateOffer } from '../../../../shared/bots/bot-proposal'
import { NativeChatBotCreateOfferCard } from './NativeChatBotCreateOfferCard'

const state = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  let bots: Bot[] = []
  return {
    getBots: () => bots,
    setBots: (next: Bot[]) => {
      bots = next
      listeners.forEach((listener) => listener())
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dialogMounts: 0,
    dialogUnmounts: 0
  }
})

vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => useSyncExternalStore(state.subscribe, state.getBots, state.getBots),
  useCardBot: (botId: string) => {
    const bots = useSyncExternalStore(state.subscribe, state.getBots, state.getBots)
    return {
      bot: bots.find((entry) => entry.id === botId) ?? null,
      ref: { hostId: 'local', id: botId }
    }
  },
  createBot: vi.fn(),
  openBotHomeTabById: vi.fn(),
  refreshBotHost: vi.fn(),
  updateBot: vi.fn()
}))

vi.mock('@/lib/bot-host-status', () => ({ botHostHas: () => true }))
vi.mock('@/store', () => ({
  useAppStore: (selector: (s: { workspaceLineageByChildKey: Record<string, never> }) => unknown) =>
    selector({ workspaceLineageByChildKey: {} })
}))
vi.mock('../bots/use-bot-offer-agent-check', () => ({
  useBotOfferAgentCheck: () => ({ check: { kind: 'ready' }, recheck: () => {} })
}))
vi.mock('../bots/NewBotDialog', () => ({
  NewBotDialog: ({ open }: { open: boolean }) => {
    const [draft, setDraft] = useState('initial')
    useEffect(() => {
      state.dialogMounts += 1
      return () => {
        state.dialogUnmounts += 1
      }
    }, [])
    if (!open) {
      return null
    }
    return (
      <div data-testid="new-bot-dialog">
        <span data-testid="dialog-draft">{draft}</span>
        <button type="button" onClick={() => setDraft('edited-by-user')}>
          Edit draft
        </button>
      </div>
    )
  }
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

const OFFER: BotCreateOffer = {
  botId: 'proposer',
  offerId: 'offer-template-1',
  offeredAt: 1000,
  proposal: {
    name: 'Cutter',
    purpose: 'Tracks release blockers.',
    templateId: 'release'
  }
}

afterEach(() => {
  state.setBots([])
  state.dialogMounts = 0
  state.dialogUnmounts = 0
})

it('keeps the Edit dialog mounted with user edits across template-install and provisional dismissal rollbacks while hiding card actions when dismissed', async () => {
  const proposer = makeBot('proposer', 'Home')
  state.setBots([proposer])

  render(
    <TooltipProvider>
      <NativeChatBotCreateOfferCard
        offer={OFFER}
        messageId="bot-create-offer:offer-template-1"
        fallback=""
      />
    </TooltipProvider>
  )

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  await screen.findByTestId('new-bot-dialog')
  expect(state.dialogMounts).toBe(1)

  fireEvent.click(screen.getByRole('button', { name: 'Edit draft' }))
  expect(screen.getByTestId('dialog-draft').textContent).toBe('edited-by-user')

  // botOfferCreation publishes acceptedOffers before installing the template package (`open -> created`).
  const createdBot = makeBot('created-1', 'Cutter')
  act(() => {
    state.setBots([
      { ...proposer, acceptedOffers: [{ offerId: OFFER.offerId, botId: createdBot.id }] },
      createdBot
    ])
  })
  expect(screen.getByTestId('dialog-draft').textContent).toBe('edited-by-user')
  expect(state.dialogUnmounts).toBe(0)

  // Template install fails and rolls back (`created -> open`): dialog stays mounted with user's edits intact.
  act(() => {
    state.setBots([proposer])
  })
  expect(screen.getByTestId('dialog-draft').textContent).toBe('edited-by-user')
  expect(state.dialogMounts).toBe(1)
  expect(state.dialogUnmounts).toBe(0)

  // Remote dismissal hides card actions immediately while keeping an already-open Edit draft intact
  // (and stale submission is still rejected by host botOfferCreation).
  act(() => {
    state.setBots([
      {
        ...proposer,
        offerAnswers: [{ cardId: 'bot-create-offer:offer-template-1', dismissed: true }]
      }
    ])
  })
  expect(screen.queryByRole('button', { name: 'Create bot' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(screen.getByTestId('dialog-draft').textContent).toBe('edited-by-user')
  expect(state.dialogUnmounts).toBe(0)
})
