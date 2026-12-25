// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityInboxRow } from './ActivityInboxRow'

vi.mock('@/lib/window-activity/use-now', () => ({
  useNow: () => 1_700_000_060_000
}))

vi.mock('@/i18n/use-translate', () => ({
  useIntlLocale: () => 'en-US'
}))

afterEach(() => {
  cleanup()
})

function stubTop(element: Element, top: number): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      top,
      bottom: top + 80,
      left: 0,
      right: 260,
      width: 260,
      height: 80,
      x: 0,
      y: top,
      toJSON: () => ({})
    })
  })
}

function renderInScroller({ isFirst = false, rowTop = 100, scrollerTop = 0 }) {
  const result = render(
    <div data-testid="scroller" style={{ overflowY: 'auto' }}>
      <div role="list" className="group/inbox isolate">
        <ActivityInboxRow
          rowKey="row-1"
          isFirst={isFirst}
          avatar={<span />}
          title="Triage bot"
          timestamp={1_700_000_000_000}
          line="Windows relay drops after sleep"
          contextIcon={<span />}
          context="#35 · Merge these two tickets?"
          actions={<button type="button">Mark as read</button>}
          selected={false}
          onOpen={() => {}}
        />
      </div>
    </div>
  )
  const scroller = result.getByTestId('scroller')
  const row = result.getByRole('listitem')
  const pill = row.querySelector<HTMLElement>('[data-activity-inbox-actions-placement]')!
  stubTop(scroller, scrollerTop)
  stubTop(row, rowTop)
  return { ...result, scroller, row, pill }
}

describe('ActivityInboxRow hover pill placement', () => {
  it('keeps the first row inset regardless of headroom', () => {
    const { row, pill } = renderInScroller({ isFirst: true, rowTop: 100, scrollerTop: 0 })
    fireEvent.pointerEnter(row)
    expect(pill.dataset.activityInboxActionsPlacement).toBe('inset')
  })

  it('straddles the top seam at >= 16px headroom and falls back to inset below 16px', () => {
    const { scroller, row, pill } = renderInScroller({ rowTop: 16, scrollerTop: 0 })
    fireEvent.pointerEnter(row)
    expect(pill.dataset.activityInboxActionsPlacement).toBe('seam')

    // Scrolling the active row into the top 16px flips placement live without re-entering.
    stubTop(row, 15)
    fireEvent.scroll(scroller)
    expect(pill.dataset.activityInboxActionsPlacement).toBe('inset')

    // Scrolling back down restores seam placement.
    stubTop(row, 32)
    fireEvent.scroll(scroller)
    expect(pill.dataset.activityInboxActionsPlacement).toBe('seam')
  })

  it('updates placement on scroll while keyboard-focused and removes the scroll listener on blur', () => {
    const { scroller, row, pill } = renderInScroller({ rowTop: 80, scrollerTop: 0 })
    const addSpy = vi.spyOn(scroller, 'addEventListener')
    const removeSpy = vi.spyOn(scroller, 'removeEventListener')
    const rowButton = row.querySelector<HTMLButtonElement>('[data-activity-inbox-row-button]')!

    fireEvent.focus(rowButton)
    expect(addSpy).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true })
    expect(pill.dataset.activityInboxActionsPlacement).toBe('seam')

    stubTop(row, 4)
    fireEvent.scroll(scroller)
    expect(pill.dataset.activityInboxActionsPlacement).toBe('inset')

    fireEvent.blur(rowButton, { relatedTarget: document.body })
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function))
  })

  it('does not apply an asymmetric hover z-lift that would let an upper hovered row cover a lower focused row pill', () => {
    const { row } = renderInScroller({ rowTop: 100, scrollerTop: 0 })
    expect(row.className).not.toMatch(/\bhover:z-/)
    expect(row.className).not.toMatch(/\bfocus-within:z-/)
  })
})

describe('ActivityInboxRow picked state', () => {
  it('marks a picked row with its checkbox only, not the card multi-select rim', () => {
    const { getByRole } = render(
      <div role="list" className="group/inbox isolate" data-picking="true">
        <ActivityInboxRow
          rowKey="row-1"
          avatar={<span />}
          title="Triage bot"
          line={null}
          contextIcon={<span />}
          context="#35"
          pick={{ picked: true, label: 'Select Triage bot', onToggle: () => {} }}
          selected={false}
          onOpen={() => {}}
        />
      </div>
    )
    expect(getByRole('checkbox', { name: 'Select Triage bot' }).getAttribute('data-state')).toBe(
      'checked'
    )
    const rowButton = getByRole('listitem').querySelector('[data-activity-inbox-row-button]')!
    expect(rowButton.hasAttribute('data-worktree-card-selected')).toBe(false)
  })
})
