// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Bot } from '../../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

const mocks = vi.hoisted(() => ({
  createBotItem: vi.fn(),
  botHostTakes: vi.fn()
}))

vi.mock('../../bots/items/bot-item-owner-writes', () => ({
  createBotItem: mocks.createBotItem
}))

vi.mock('../../bots/bot-host-capability', () => ({
  botHostTakes: mocks.botHostTakes
}))

vi.mock('../../bots/BotAvatar', () => ({
  BotAvatar: () => <span data-testid="bot-avatar" />
}))

import { BotTasksCreateDialog } from './BotTasksCreateDialog'

const BOT_LOCAL = {
  id: 'bot-local',
  name: 'Builder Bot',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folderWorkspaceId: 'ws-local',
  agent: 'codex',
  paused: false
} as unknown as Bot

describe('BotTasksCreateDialog', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.clear()
  })

  it('defaults to Start immediately and submits startImmediately=true, and supports Save as Planned', async () => {
    mocks.botHostTakes.mockReturnValue(true)
    mocks.createBotItem.mockResolvedValue({
      item: { uid: 'u-new', number: 99, title: 'Ship it' },
      eventId: 'e1',
      woke: true
    })
    const onOpenChange = vi.fn()
    const onCreated = vi.fn()

    render(
      <BotTasksCreateDialog
        open
        onOpenChange={onOpenChange}
        bots={[BOT_LOCAL]}
        hostLabels={new Map([[LOCAL_EXECUTION_HOST_ID, 'Mac Studio']])}
        onCreated={onCreated}
      />
    )

    const startRadio = screen.getByRole('radio', { name: /Start immediately/i })
    const plannedRadio = screen.getByRole('radio', { name: /Save as Planned/i })
    expect(startRadio.getAttribute('aria-checked')).toBe('true')
    expect(plannedRadio.getAttribute('aria-checked')).toBe('false')

    fireEvent.change(screen.getByLabelText(/Title/i), { target: { value: 'Ship it' } })
    fireEvent.click(screen.getByRole('button', { name: /Create & start/i }))

    await waitFor(() => {
      expect(mocks.createBotItem).toHaveBeenCalledWith(BOT_LOCAL, {
        title: 'Ship it',
        status: 'working',
        startImmediately: true
      })
    })
    expect(onCreated).toHaveBeenCalledTimes(1)

    // Switch to Save as Planned
    mocks.createBotItem.mockClear()
    fireEvent.click(plannedRadio)
    expect(plannedRadio.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: /Save as Planned/i }))

    await waitFor(() => {
      expect(mocks.createBotItem).toHaveBeenCalledWith(BOT_LOCAL, {
        title: 'Ship it',
        status: 'planned',
        startImmediately: false
      })
    })
  })

  it('shows graceful capability notice when target host lacks bots.item-owner-add.v1', () => {
    mocks.botHostTakes.mockReturnValue(false)
    render(
      <BotTasksCreateDialog
        open
        onOpenChange={vi.fn()}
        bots={[BOT_LOCAL]}
        hostLabels={new Map([[LOCAL_EXECUTION_HOST_ID, 'Mac Studio']])}
        onCreated={vi.fn()}
      />
    )
    expect(screen.getByText(/needs an Orca update/i)).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: /Create & start/i }) as HTMLButtonElement).disabled
    ).toBe(true)
  })
})
