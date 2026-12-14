// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MobileNativeChatQueuedMessages } from './MobileNativeChatQueuedMessages'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import { MobileNativeChatQueueAbovePromptContext } from '../../lower-region/mobile-native-chat-lower-region-context'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('react-native-svg', () => ({ default: 'svg', Svg: 'svg', Path: 'path' }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null }
}))
vi.mock('../../../../theme/use-large-system-text', () => ({ useLargeSystemText: vi.fn() }))
vi.mock('../../../../components/reorder/DragReorderList', () => ({
  DragReorderList: () => null
}))
vi.mock('../../../../components/sheets/ActionSheetModal', () => ({ ActionSheetModal: () => null }))
vi.mock('./MobileQueuedMessageCardRow', () => ({ MobileQueuedMessageCardRow: () => null }))
vi.mock('./MobileQueuedMessageScrollList', () => ({ MobileQueuedMessageScrollList: () => null }))

it.each([false, true])('keeps paused queue actions together with large text %s', (largeText) => {
  vi.mocked(useLargeSystemText).mockReturnValue(largeText)
  const cards: MobileQueuedMessageCard[] = ['Run the tests', 'Update the docs'].map(
    (line, position) => ({
      messageId: String(position),
      position,
      text: line,
      state: 'waiting',
      hold: 'paused',
      line,
      needsAttention: false,
      caption: null
    })
  )
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() =>
      root.render(
        <MobileNativeChatQueuedMessages
          cards={cards}
          pause={{ reason: 'stopped' }}
          sendAll={{ block: 'held', send: async () => true }}
          onClearAll={async () => true}
          onResume={async () => true}
        />
      )
    )
    const header = container.querySelector('[data-testid="queued-header"]')!
    const chevron = header.querySelector('[data-testid="queued-fold-chevron"]')
    const actionRow = largeText ? header.nextElementSibling! : header
    const actions = [...actionRow.querySelectorAll('[role="button"][aria-label]')].filter(
      (button) => button.getAttribute('data-testid') !== 'queued-fold-toggle'
    )
    expect(actions.map((button) => button.textContent)).toEqual(['Send all', 'Resume', ''])
    expect(actions[0]?.getAttribute('aria-disabled')).toBe('true')
    expect(actions[2]?.getAttribute('aria-label')).toBe('Delete all')
    expect(chevron?.previousElementSibling).toBe(largeText ? header.firstElementChild : actions[2])
    expect(actionRow.nextElementSibling?.textContent).toBe(
      'A queued message is held and must be sent on its own.'
    )
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})

it('shows a single-line header without disabled Send all or block text above a prompt card', () => {
  vi.mocked(useLargeSystemText).mockReturnValue(false)
  const card: MobileQueuedMessageCard = {
    messageId: '0',
    position: 0,
    text: 'Run the tests',
    state: 'waiting',
    hold: 'turn',
    line: 'Run the tests',
    needsAttention: false,
    caption: null
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const render = (cards: MobileQueuedMessageCard[]) =>
    act(() =>
      root.render(
        <MobileNativeChatQueueAbovePromptContext value={true}>
          <MobileNativeChatQueuedMessages
            cards={cards}
            sendAll={{ block: 'prompt', send: async () => true }}
          />
        </MobileNativeChatQueueAbovePromptContext>
      )
    )
  try {
    render([card, { ...card, messageId: '1', position: 1 }])
    const toggle = container.querySelector<HTMLElement>('[data-testid="queued-fold-toggle"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).toBe('Queued·2')
    act(() => toggle.click())
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    render([{ ...card, hold: 'returned', needsAttention: true, caption: 'Send failed' }])
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
