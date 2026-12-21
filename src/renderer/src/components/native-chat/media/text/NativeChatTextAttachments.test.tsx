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
import { NativeChatFileCard } from '../../files/NativeChatFileCard'
import { NativeChatComposerHostOfflineContext } from '../../attachments/uploads/native-chat-upload-refusal-copy'
import { NativeChatUserMessageRow } from '../../messages/rows/NativeChatUserMessageRow'
import { AttachmentTextSource } from '../../../../../../shared/attachment-text/attachment-text-source'
import { AttachmentTextScrollView } from './AttachmentTextScrollView'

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

describe('attachment text preview keyboard scrolling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const press = (init: KeyboardEventInit, rowsPerBlock?: number) => {
    const source = new AttachmentTextSource('/tmp/a.txt', async () => {
      throw new Error('unused')
    })
    if (rowsPerBlock) {
      vi.spyOn(source, 'rowCount').mockReturnValue(rowsPerBlock)
    }
    const view = render(<AttachmentTextScrollView source={source} revision={0} demand={() => {}} />)
    const node = view.container.querySelector<HTMLElement>('[tabindex="0"]')!
    Object.defineProperty(node, 'clientHeight', { configurable: true, value: 200 })
    node.scrollTop = 600
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    fireEvent(node, event)
    view.unmount()
    return { prevented: event.defaultPrevented, top: node.scrollTop }
  }

  it('pages down on Space and up on Shift+Space', () => {
    expect(press({ key: ' ' })).toEqual({ prevented: true, top: 800 })
    expect(press({ key: ' ', shiftKey: true })).toEqual({ prevented: true, top: 400 })
  })

  it('leaves other modified chords to the platform', () => {
    for (const init of [
      { key: 'ArrowDown', shiftKey: true },
      { key: 'PageDown', ctrlKey: true },
      { key: 'End', metaKey: true }
    ]) {
      expect(press(init)).toEqual({ prevented: false, top: 600 })
    }
  })

  it('pages a scaled track on macOS Alt+ArrowDown but leaves it to the platform elsewhere', () => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
    const scaled = press({ key: 'ArrowDown', altKey: true }, 1_000_000)
    expect(scaled.prevented).toBe(true)
    expect(scaled.top).toBeCloseTo(680)
    userAgent.mockReturnValue('Windows NT 10.0')
    expect(press({ key: 'ArrowDown', altKey: true })).toEqual({ prevented: false, top: 600 })
  })

  it('keeps an unreachable file card neutral when the host offline row is shown', () => {
    const unreachableState = {
      status: 'failed' as const,
      reason: "Can't reach demo-server.",
      scope: 's',
      owner: {
        kind: 'runtime-session' as const,
        environmentId: 'env-1',
        pairingRevision: 1,
        sessionId: 's-1'
      },
      unreachable: true as const
    }
    const view = render(
      <NativeChatComposerHostOfflineContext value={{ hostOffline: true, scope: 's' }}>
        <NativeChatFileCard
          variant="card"
          path="/tmp/demo-recording.mov"
          name="demo-recording.mov"
          meta="MOV"
          uploadState={unreachableState}
          action={null}
        />
      </NativeChatComposerHostOfflineContext>
    )
    expect(view.container.querySelector('.border-destructive\\/70')).toBeNull()
    expect(view.container.querySelector('.text-destructive')).toBeNull()
    expect(view.container.textContent).toContain('MOV')
  })
})
