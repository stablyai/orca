// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { openBotSession } from '../bot-session-open'
import { BotItemHeader } from './BotItemHeader'
import { BotItemLinkOpenedContext } from './bot-item-link-opened'
import { botItemChatTarget } from './bot-item-chat-target'

vi.mock('../bot-session-open', () => ({ openBotSession: vi.fn() }))

const snoozing = { snooze: vi.fn(), pick: vi.fn(), dialog: null }

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

it('opens the parent chat when the header chat title is clicked', () => {
  const onLinkOpened = vi.fn()
  const item = makeTestBotItem(42, {
    chat: { id: 'side-chat-1', kind: 'chat', title: 'PR triage' }
  })
  render(
    <TooltipProvider>
      <BotItemLinkOpenedContext value={onLinkOpened}>
        <BotItemHeader
          bot={fixtureCos}
          item={item}
          chat={botItemChatTarget(fixtureCos, item)}
          chatTitle="PR triage"
          deleted={false}
          onStatus={vi.fn()}
          snoozing={snoozing}
          headerRef={{ current: null }}
        />
      </BotItemLinkOpenedContext>
    </TooltipProvider>
  )

  fireEvent.click(screen.getByRole('button', { name: 'PR triage' }))

  expect(openBotSession).toHaveBeenCalledExactlyOnceWith(fixtureCos, 'side-chat-1')
  expect(onLinkOpened).toHaveBeenCalledTimes(1)
})

it('falls back to Home Chat when the original chat was deleted and disables when no target exists', () => {
  const deletedItem = makeTestBotItem(43, {
    chat: { id: 'gone-chat', kind: 'chat', title: 'Old chat', gone: true }
  })
  const { rerender } = render(
    <TooltipProvider>
      <BotItemHeader
        bot={fixtureCos}
        item={deletedItem}
        chat={botItemChatTarget(fixtureCos, deletedItem)}
        chatTitle="Home Chat"
        deleted={false}
        onStatus={vi.fn()}
        snoozing={snoozing}
        headerRef={{ current: null }}
      />
    </TooltipProvider>
  )

  const fallback = screen.getByRole('button', { name: 'Home Chat' })
  expect(fallback.getAttribute('title')).toBe('Original chat was deleted. Opens Home Chat.')
  fireEvent.click(fallback)
  expect(openBotSession).toHaveBeenCalledExactlyOnceWith(fixtureCos, fixtureCos.chatSessionId)

  vi.clearAllMocks()
  const noHomeBot = { ...fixtureCos, chatSessionId: null }
  rerender(
    <TooltipProvider>
      <BotItemHeader
        bot={noHomeBot}
        item={deletedItem}
        chat={botItemChatTarget(noHomeBot, deletedItem)}
        chatTitle="Old chat"
        deleted={false}
        onStatus={vi.fn()}
        snoozing={snoozing}
        headerRef={{ current: null }}
      />
    </TooltipProvider>
  )

  const disabled = screen.getByRole('button', { name: 'Old chat' })
  expect(disabled.hasAttribute('disabled')).toBe(true)
  fireEvent.click(disabled)
  expect(openBotSession).not.toHaveBeenCalled()
})
