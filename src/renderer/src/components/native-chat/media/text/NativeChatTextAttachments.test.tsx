// @vitest-environment happy-dom

import { createRef } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentMessageSource } from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import { nativeChatFindSource } from '../../../../../../shared/native-chat/find/native-chat-find-text'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { queuedMessageEditableText } from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit'
import { NativeChatAgentMessageCard } from '../../messages/rows/NativeChatAgentMessageCard'
import { NativeChatUserMessageRow } from '../../messages/rows/NativeChatUserMessageRow'

beforeEach(() => {
  Reflect.set(window, 'api', {
    fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) },
    shell: { openFilePath: vi.fn().mockResolvedValue(true) },
    gh: { enqueuePRRefresh: vi.fn().mockResolvedValue(undefined) },
    ui: { writeClipboardText: vi.fn().mockResolvedValue(undefined) }
  })
})

afterEach(cleanup)

describe('sent user bubble attachment token hiding', () => {
  const renderUserRow = (text: string) => {
    const message: NativeChatMessage = {
      id: 'msg-user-1',
      role: 'user',
      source: 'transcript',
      timestamp: 1,
      blocks: [{ type: 'text', text }]
    }
    const content = deriveNativeChatRowContent(message.blocks)
    return render(
      <TooltipProvider>
        <NativeChatUserMessageRow
          message={message}
          markdown={content.markdown}
          prose={content.prose}
          rowRef={createRef()}
          onRefolded={() => {}}
          structuredAttachments
        />
      </TooltipProvider>
    )
  }

  it('hides the carded path from bubble text while keeping the card, Copy, and Edit intact', async () => {
    const raw = '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    const view = renderUserRow(raw)

    expect(screen.getByText('sorry heres the full one')).toBeTruthy()
    expect(screen.getByText('quarterly report 2.pdf')).toBeTruthy()
    expect(view.container.textContent).not.toContain('/Users/alex/Downloads/quarterly report 2.pdf')

    fireEvent.click(screen.getByRole('button', { name: 'Copy message' }))
    await waitFor(() => expect(window.api.ui.writeClipboardText).toHaveBeenCalledWith(raw))
    expect(
      queuedMessageEditableText({
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: raw }]
      })
    ).toBe(raw)
  })

  it('shows only the card with no empty prose when a message is only a file', () => {
    const view = renderUserRow('@"/Users/alex/Downloads/quarterly report 2.pdf"')

    expect(screen.getByText('quarterly report 2.pdf')).toBeTruthy()
    expect(view.container.querySelector('.native-chat-markdown')).toBeNull()
    expect(view.container.textContent).not.toContain('/Users/alex/Downloads/quarterly report 2.pdf')
  })

  it('keeps sender-message card prose consistent with Find for a file-only message', () => {
    const raw = '@/Users/alex/Downloads/report.pdf'
    const from: AgentMessageSource = {
      kind: 'agent',
      senders: [
        {
          party: { address: 'term_sender', terminalHandle: 'term_sender', orcaSessionId: null },
          name: 'Worker'
        }
      ],
      orchestration: null
    }
    const message: NativeChatMessage = {
      id: 'msg-sender-1',
      role: 'user',
      from,
      source: 'transcript',
      timestamp: 1,
      blocks: [{ type: 'text', text: raw }]
    }
    expect(nativeChatFindSource(message)).toBe(raw)

    const view = render(
      <TooltipProvider>
        <NativeChatAgentMessageCard
          message={message}
          from={from}
          textAttachmentContent={raw}
          onRefolded={() => {}}
        />
      </TooltipProvider>
    )
    fireEvent.click(view.container.querySelector('button[aria-expanded]')!)
    expect(view.container.querySelector('.native-chat-markdown')?.textContent).toContain(raw)
  })
})
