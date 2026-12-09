// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  flashChatPaneRim,
  flashRoomPaneRim,
  FOCUSED_PANE_FLASH_MS,
  takePendingChatPaneFlash
} from './focused-pane-rim-flash'

afterEach(() => {
  document.body.innerHTML = ''
  vi.useRealTimers()
})

function mountOverlay(
  attribute: string,
  tabId: string,
  withPaneCard = true
): {
  host: HTMLDivElement
  card: HTMLDivElement | null
} {
  const host = document.createElement('div')
  host.setAttribute(attribute, tabId)
  let card: HTMLDivElement | null = null
  if (withPaneCard) {
    card = document.createElement('div')
    card.setAttribute('data-pane-card', '')
    host.appendChild(card)
  }
  document.body.appendChild(host)
  return { host, card }
}

describe('focused-pane-rim-flash (room overlay support)', () => {
  it('flashes a visible room overlay pane card via data-room-overlay-tab-id and clears after timeout', () => {
    vi.useFakeTimers()
    const { card } = mountOverlay('data-room-overlay-tab-id', 'room-tab-1')

    flashRoomPaneRim('room-tab-1')

    expect(card!.classList.contains('pane-focus-rim-flash')).toBe(true)

    vi.advanceTimersByTime(FOCUSED_PANE_FLASH_MS)
    expect(card!.classList.contains('pane-focus-rim-flash')).toBe(false)
  })

  it('falls back to flashing the room overlay host when no data-pane-card exists', () => {
    const { host } = mountOverlay('data-room-overlay-tab-id', 'room-tab-host', false)

    flashRoomPaneRim('room-tab-host')

    expect(host.classList.contains('pane-focus-rim-flash')).toBe(true)
  })

  it('keeps chat and room overlay selectors distinct', () => {
    const { card: roomCard } = mountOverlay('data-room-overlay-tab-id', 'tab-shared')
    const { card: chatCard } = mountOverlay(
      'data-structured-agent-session-overlay-tab-id',
      'tab-other'
    )

    flashChatPaneRim('tab-shared')
    expect(roomCard!.classList.contains('pane-focus-rim-flash')).toBe(false)

    flashRoomPaneRim('tab-other')
    expect(chatCard!.classList.contains('pane-focus-rim-flash')).toBe(false)

    flashRoomPaneRim('tab-shared')
    expect(roomCard!.classList.contains('pane-focus-rim-flash')).toBe(true)
  })

  it('queues a pending room flash when the overlay is hidden and applies it when shown', () => {
    const { host, card } = mountOverlay('data-room-overlay-tab-id', 'room-tab-pending')
    host.hidden = true

    flashRoomPaneRim('room-tab-pending')
    expect(card!.classList.contains('pane-focus-rim-flash')).toBe(false)

    host.hidden = false
    takePendingChatPaneFlash('room-tab-pending', host)
    expect(card!.classList.contains('pane-focus-rim-flash')).toBe(true)
  })
})
