// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotGroupItemsEmptyState } from './BotGroupItemsEmptyState'

afterEach(cleanup)

const localMember: Bot = { ...fixtureCos, id: 'bot-local', name: 'Linden', hostId: 'local' }
const group = {
  hostId: 'local' as const,
  name: 'Platform',
  remoteMembers: [
    {
      environmentId: 'env-1',
      botId: 'bot-remote',
      chatSessionId: 'chat-remote',
      computer: 'Mac Studio',
      joinedAfter: 1,
      name: 'Kestrel',
      avatar: null,
      agent: 'claude' as const
    }
  ]
}

describe('BotGroupItemsEmptyState', () => {
  it('keeps the paired-computer Show everywhere action enabled while offline', () => {
    const onShowEverywhere = vi.fn()
    render(
      <BotGroupItemsEmptyState
        group={group}
        members={[localMember]}
        ready
        rows
        offline
        failedRetry={null}
        shownScope="group"
        shownBots={[]}
        needsYou={false}
        onClearFilters={vi.fn()}
        onShowEverywhere={onShowEverywhere}
      />
    )

    const button = screen.getByRole('button', { name: 'Show everywhere' })
    expect(button.closest('fieldset[disabled]')).toBeNull()
    fireEvent.click(button)
    expect(onShowEverywhere).toHaveBeenCalledTimes(1)
  })

  it('keeps Show everywhere enabled while disabling filtered-empty clear action when offline', () => {
    const onShowEverywhere = vi.fn()
    const onClearFilters = vi.fn()
    render(
      <BotGroupItemsEmptyState
        group={group}
        members={[localMember]}
        ready
        rows={false}
        offline
        failedRetry={null}
        shownScope="group"
        shownBots={[]}
        needsYou
        onClearFilters={onClearFilters}
        onShowEverywhere={onShowEverywhere}
      />
    )

    const showEverywhere = screen.getByRole('button', { name: 'Show everywhere' })
    const clearFilters = screen.getByRole('button', { name: 'Clear filters' })
    expect(showEverywhere.closest('fieldset[disabled]')).toBeNull()
    expect(clearFilters.closest('fieldset[disabled]')).not.toBeNull()

    fireEvent.click(showEverywhere)
    expect(onShowEverywhere).toHaveBeenCalledTimes(1)
  })

  it('disables initial read-failure Retry when offline', () => {
    render(
      <BotGroupItemsEmptyState
        group={group}
        members={[localMember]}
        ready={false}
        rows={false}
        offline
        failedRetry={vi.fn()}
        shownScope="group"
        shownBots={[]}
        needsYou={false}
        onClearFilters={vi.fn()}
        onShowEverywhere={vi.fn()}
      />
    )

    const retry = screen.getByRole('button', { name: 'Retry' })
    expect(retry.closest('fieldset[disabled]')).not.toBeNull()
  })
})
