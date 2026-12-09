// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { BotItemRow } from './BotItemRow'

vi.mock('../BotPanelRow', () => ({
  BotRowHoverCard: ({
    card,
    children
  }: {
    card: React.ReactNode
    children: React.ReactElement
  }) => (
    <>
      {children}
      {card ? <div data-testid="hover-card">{card}</div> : null}
    </>
  )
}))

afterEach(cleanup)

const NOW = new Date(2026, 11, 8, 12, 0, 0).getTime()
const AT_424 = new Date(2026, 11, 8, 4, 24, 0).getTime()

function renderRow(item: BotItem, snoozed = false) {
  return render(
    <TooltipProvider>
      <BotItemRow
        item={item}
        stale={false}
        snoozed={snoozed}
        snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
        unseen={false}
        selected={false}
        selecting={false}
        now={NOW}
        onSelect={() => {}}
        onAction={() => {}}
      />
    </TooltipProvider>
  )
}

describe('BotItemRow Waiting hover card', () => {
  it('shows "Waiting on ..." heading and non-duplicate note for a linked Waiting row', () => {
    const item = makeTestBotItem(748, {
      title: 'Fix flaky checkout test',
      status: 'waiting',
      lastActivityAt: NOW - 15 * 60_000,
      wait: { text: 'Checks rerunning on PR #48061.', at: NOW - 15 * 60_000 },
      links: [
        {
          kind: 'automation',
          ref: 'a1',
          name: 'PR o/r#48061',
          active: true,
          on: [{ source: 'github', event: 'ci_finished', subject: 'o/r#48061' }],
          wakesAt: AT_424
        }
      ]
    })

    renderRow(item)
    const card = screen.getByTestId('hover-card')
    expect(card.textContent).toContain('Waiting on CI checks · until 4:24 AM')
    expect(card.textContent).toContain('Checks rerunning on PR #48061.')
    expect(card.textContent).not.toContain('Fix flaky checkout test')
    // Row corner keeps idle age untouched.
    expect(screen.getByText('15m')).toBeTruthy()
  })

  it('shows hover card even when a linked Waiting row has no separate note', () => {
    const item = makeTestBotItem(736, {
      title: 'Re-check usage limit',
      status: 'waiting',
      wait: null,
      links: [{ kind: 'automation', ref: 'a1', name: 'Usage', active: true, wakesAt: AT_424 }]
    })

    renderRow(item)
    const card = screen.getByTestId('hover-card')
    expect(card.textContent).toBe('Waiting on reminder · 4:24 AM')
    const button = document.querySelector<HTMLButtonElement>('[data-bot-item-open]')!
    expect(button.getAttribute('title')).toBeNull()
    expect(button.getAttribute('aria-describedby')).toBeTruthy()
  })

  it('preserves existing hover card behavior for unlinked Waiting rows', () => {
    const withNote = makeTestBotItem(733, {
      title: 'Get final icon set',
      status: 'waiting',
      wait: { text: 'Asked Priya by email.', at: NOW - 60 * 60_000 },
      links: []
    })
    renderRow(withNote)
    const card = screen.getByTestId('hover-card')
    expect(card.textContent).toContain('Get final icon set')
    expect(card.textContent).toContain('Asked Priya by email.')
    cleanup()

    const withoutNote = makeTestBotItem(734, {
      title: 'Wait on vendor',
      status: 'waiting',
      wait: null,
      links: []
    })
    renderRow(withoutNote)
    expect(screen.queryByTestId('hover-card')).toBeNull()
    const button = document.querySelector<HTMLButtonElement>('[data-bot-item-open]')!
    expect(button.getAttribute('title')).toBe('Wait on vendor')
  })

  it('does not show the Waiting hover card when the row is snoozed', () => {
    const item = makeTestBotItem(729, {
      title: 'Renew TLS certificate',
      status: 'waiting',
      snoozedUntil: AT_424,
      wait: { text: 'Waiting on reminder.', at: NOW - 60_000 },
      links: [{ kind: 'automation', ref: 'a1', name: 'Reminder', active: true, wakesAt: AT_424 }]
    })
    renderRow(item, true)
    expect(screen.queryByTestId('hover-card')).toBeNull()
  })

  it('re-renders memoized Waiting row when its linked automation changes without a version bump', () => {
    const base = makeTestBotItem(741, {
      title: 'Confirm launch date',
      status: 'waiting',
      wait: { text: 'Asked Maya in #launch.', at: NOW - 60_000 },
      links: []
    })
    const { rerender } = renderRow(base)
    expect(screen.getByTestId('hover-card').textContent).toContain('Confirm launch date')

    const withLink: BotItem = {
      ...base,
      links: [
        {
          kind: 'automation',
          ref: 'a1',
          name: 'Slack',
          active: true,
          on: [{ source: 'slack', event: 'message' }]
        }
      ]
    }
    rerender(
      <TooltipProvider>
        <BotItemRow
          item={withLink}
          stale={false}
          snoozed={false}
          snoozing={{ snooze: () => {}, pick: () => {}, dialog: null }}
          unseen={false}
          selected={false}
          selecting={false}
          now={NOW}
          onSelect={() => {}}
          onAction={() => {}}
        />
      </TooltipProvider>
    )
    expect(screen.getByTestId('hover-card').textContent).toContain('Waiting on Slack reply')
  })
})
