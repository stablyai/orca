// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as OrcaChatDelete from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { AgentRowDeleteChatItem } from './AgentRowDeleteChatItem'

const deleteChat = vi.fn(async () => true)

vi.mock('@/lib/agent-session/chat-deletion/orca-chat-delete', async (importOriginal) => ({
  ...(await importOriginal<typeof OrcaChatDelete>()),
  useDeleteOrcaChat: () => deleteChat
}))

afterEach(() => {
  cleanup()
  deleteChat.mockClear()
})

function renderItem(sessionId: string): HTMLElement {
  render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuContent>
          <AgentRowDeleteChatItem chat={{ hostId: 'local', sessionId }} />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  return screen.getByRole('menuitem', { name: /Delete chat/ })
}

it('deletes the row’s chat on its host', () => {
  fireEvent.click(renderItem('s-1'))
  expect(deleteChat).toHaveBeenCalledWith({ hostId: 'local', sessionId: 's-1' })
})

it('stays off for a group room’s member chat', () => {
  const item = renderItem('bot-group-member-s-1')
  expect(item.getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(item)
  expect(deleteChat).not.toHaveBeenCalled()
})
