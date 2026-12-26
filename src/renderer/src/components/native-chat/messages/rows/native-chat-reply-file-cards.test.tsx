// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { nativeChatFindMessageText } from '../../../../../../shared/native-chat/find/native-chat-find-text'
import { nativeChatFindEntryOf } from '../../viewport/find/native-chat-host-find'
import { findDomTextSearchRanges } from '@/lib/text-search/dom-text-search-highlights'
import { NativeChatAssistantMessageRow } from './NativeChatAssistantMessageRow'

afterEach(() => cleanup())

const STORED =
  '/home/bot/.config/orca/agent-session-attachments/f36a7726-a8ef-4a43-be04-dc00aed42659/report.pdf'

function renderReply(text: string, working = false) {
  const message: NativeChatMessage = {
    id: 'assistant-1',
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: 1_800_000_005_000,
    source: 'transcript'
  }
  return render(
    <NativeChatAssistantMessageRow
      props={{
        message,
        expandSignal: false,
        endsResponse: true,
        activeTurnIsWorking: working,
        trailingRun: working,
        onScrollMessageToTop: () => {}
      }}
      content={deriveNativeChatRowContent(message.blocks)}
      run={undefined}
      rowRef={createRef()}
      scrollToTop={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
}

it('shows a stored file an agent reply names as a file card instead of its path', () => {
  const { container } = renderReply(`I made the report.\n\n@${STORED}\n\nOpen it from the card.`)
  expect(screen.getByRole('button', { name: /report\.pdf/ })).toBeTruthy()
  expect(container.textContent).not.toContain('agent-session-attachments')
  expect(container.textContent).toContain('Open it from the card.')
})

it('leaves paths outside the chat attachment store and in code as text', () => {
  const { container } = renderReply(
    `Imports read @/components/ui/button.tsx, and \`@${STORED}\` stays code.`
  )
  expect(screen.queryByRole('button', { name: /report\.pdf|button\.tsx/ })).toBeNull()
  expect(container.textContent).toContain('@/components/ui/button.tsx')
})

it('keeps sentence punctuation after a stored path as text, not in the file name', () => {
  const { container } = renderReply(`I attached @${STORED}. Open it below.`)
  expect(screen.getByRole('button', { name: /report\.pdf/ }).textContent).not.toContain('pdf.')
  expect(container.textContent).toContain('I attached. Open it below.')
})

it("draws a card's file name as the same Find match the host counts for the reply", () => {
  const text = `Here is report.pdf: @${STORED}`
  const { container } = renderReply(text)
  const drawn = findDomTextSearchRanges(container, 'report.pdf').map(nativeChatFindEntryOf)
  expect(drawn).toEqual(['assistant-1', 'assistant-1'])
  const hostText = nativeChatFindMessageText({
    id: 'assistant-1',
    role: 'assistant',
    blocks: [{ type: 'text', text }],
    timestamp: null,
    source: 'transcript'
  })
  expect(hostText.split('report.pdf')).toHaveLength(3)
})
