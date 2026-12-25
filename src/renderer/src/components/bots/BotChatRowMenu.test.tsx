// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { fixtureChat, fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotChatContextMenu } from './BotChatRowMenu'

let offline = false
const neverConfirm = async () => false
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => offline }))

afterEach(cleanup)

function pinItem(pinned: boolean): HTMLElement {
  render(
    <ConfirmationDialogContext.Provider value={neverConfirm}>
      <TooltipProvider>
        <BotChatContextMenu
          bot={fixtureCos}
          chat={fixtureChat('a', 'Release notes', { pinned })}
          onOpen={() => {}}
        >
          <button>row</button>
        </BotChatContextMenu>
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
  fireEvent.contextMenu(screen.getByText('row'))
  return screen.getByRole('menuitem', { name: /^(Pin|Unpin)/ })
}

it('offers no pin change while the computer that keeps the pins is offline', () => {
  expect(pinItem(true).hasAttribute('data-disabled')).toBe(false)
  cleanup()
  offline = true
  for (const [pinned, name] of [
    [false, 'Pin. CoS’s computer is offline'],
    [true, 'Unpin. CoS’s computer is offline']
  ] as const) {
    const item = pinItem(pinned)
    expect(item.hasAttribute('data-disabled')).toBe(true)
    expect(item.getAttribute('aria-label')).toBe(name)
    cleanup()
  }
})
