// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotToolsView } from '@/components/bots/bot-tool-checks'
import type * as BotToolsRevision from '@/components/bots/bot-tools-revision'
import type { Bot } from '../../../../../shared/bot-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotToolsSection } from './BotToolsSection'

let currentView: BotToolsView = { status: 'loading' }
const retryMock = vi.fn()

vi.mock('@/components/bots/bot-tool-checks', () => ({
  useBotTools: () => ({ view: currentView })
}))
vi.mock('@/components/bots/bot-tools-revision', async (importOriginal) => {
  const actual = await importOriginal<typeof BotToolsRevision>()
  return { ...actual, retryBotToolCheck: () => retryMock() }
})
vi.mock('@/components/bots/composio/ComposioToolRow', () => ({
  ComposioToolRow: () => null
}))
vi.mock('@/components/bots/AddBotToolDialog', () => ({
  AddBotToolDialog: () => null
}))

const BOT: Bot = {
  id: 'bot-1',
  hostId: 'local',
  name: 'Helper',
  folder: 'helper',
  folderWorkspaceId: 'fw-helper',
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
  updatedAt: 1
}

const TOOL = {
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  remote: true
}

afterEach(() => {
  cleanup()
  retryMock.mockReset()
})

describe('BotToolsSection check states', () => {
  it('hides Not confirmed and Check again while a check is still running', () => {
    currentView = {
      status: 'ready',
      tools: { agent: 'claude', own: [TOOL], inherited: [] },
      problems: { linear: { kind: 'unconfirmed' } }
    }
    const { rerender } = render(
      <TooltipProvider>
        <BotToolsSection bot={BOT} />
      </TooltipProvider>
    )
    expect(screen.queryByText('Not confirmed')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull()

    currentView = {
      status: 'ready',
      tools: { agent: 'claude', own: [TOOL], inherited: [] },
      problems: { linear: { kind: 'unconfirmed', detail: 'The check did not finish.' } }
    }
    rerender(
      <TooltipProvider>
        <BotToolsSection bot={BOT} />
      </TooltipProvider>
    )
    expect(screen.getByText('Not confirmed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check again', hidden: true })).toBeTruthy()
  })

  it('moves focus to Edit when Check again unmounts during a retry', () => {
    currentView = {
      status: 'ready',
      tools: { agent: 'claude', own: [TOOL], inherited: [] },
      problems: { linear: { kind: 'unconfirmed', detail: 'The check did not finish.' } }
    }
    const { rerender } = render(
      <TooltipProvider>
        <BotToolsSection bot={BOT} />
      </TooltipProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Linear' }))
    const checkAgain = screen.getByRole('button', { name: 'Check again' })
    checkAgain.focus()
    expect(document.activeElement).toBe(checkAgain)

    fireEvent.click(checkAgain)
    expect(retryMock).toHaveBeenCalledTimes(1)

    currentView = {
      status: 'ready',
      tools: { agent: 'claude', own: [TOOL], inherited: [] },
      problems: { linear: { kind: 'unconfirmed' } }
    }
    rerender(
      <TooltipProvider>
        <BotToolsSection bot={BOT} />
      </TooltipProvider>
    )
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }))
  })
})
