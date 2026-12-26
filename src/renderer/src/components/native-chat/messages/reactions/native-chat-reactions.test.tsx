// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { NativeChatAssistantMessageRow } from '../rows/NativeChatAssistantMessageRow'
import type { NativeChatDeliveryNotice } from '../rows/NativeChatMessageRow'
import { NativeChatUserMessageRow } from '../rows/NativeChatUserMessageRow'
import {
  NativeChatReactionScopeContext,
  getNativeChatMessageReactions,
  toggleNativeChatMessageReaction
} from './native-chat-reactions-store'

const assistantMessage: NativeChatMessage = {
  id: 'msg-1',
  role: 'assistant',
  blocks: [{ type: 'text', text: 'Deployment finished cleanly.' }],
  timestamp: 1_800_000_000_000,
  source: 'transcript'
}

const userMessage: NativeChatMessage = {
  id: 'msg-2',
  role: 'user',
  blocks: [{ type: 'text', text: 'Ship it when ready.' }],
  timestamp: 1_800_000_005_000,
  source: 'transcript'
}

function renderAssistant(message: NativeChatMessage, scope = 'session-a') {
  const content = deriveNativeChatRowContent(message.blocks)
  return render(
    <TooltipProvider>
      <NativeChatReactionScopeContext value={scope}>
        <NativeChatAssistantMessageRow
          props={{
            message,
            expandSignal: false,
            endsResponse: true,
            latestResponse: true,
            onScrollMessageToTop: () => {}
          }}
          content={content}
          run={undefined}
          rowRef={createRef()}
          scrollToTop={() => {}}
        />
      </NativeChatReactionScopeContext>
    </TooltipProvider>
  )
}

function renderUser(
  message: NativeChatMessage,
  options?: { scope?: string; deliveryNotice?: NativeChatDeliveryNotice }
) {
  const content = deriveNativeChatRowContent(message.blocks)
  return render(
    <TooltipProvider>
      <NativeChatReactionScopeContext value={options?.scope ?? 'session-a'}>
        <NativeChatUserMessageRow
          message={message}
          markdown={content.markdown}
          prose={content.prose}
          rowRef={createRef()}
          onRefolded={() => {}}
          {...(options?.deliveryNotice ? { deliveryNotice: options.deliveryNotice } : {})}
        />
      </NativeChatReactionScopeContext>
    </TooltipProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
  localStorage.clear()
})

describe('native chat reactions store', () => {
  it('toggles, isolates scopes, and persists reactions', () => {
    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '👍')
    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '🔥')

    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual(['👍', '🔥'])
    expect(getNativeChatMessageReactions('room-beta', 'msg-1')).toEqual([])

    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '👍')
    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual(['🔥'])

    toggleNativeChatMessageReaction('room-alpha', 'msg-1', '🔥')
    expect(getNativeChatMessageReactions('room-alpha', 'msg-1')).toEqual([])
    expect(localStorage.getItem('orca.nativeChat.messageReactions.v1')).toBeNull()
  })

  it('normalizes variation selectors and recovers from malformed storage', () => {
    localStorage.setItem('orca.nativeChat.messageReactions.v1', '{not valid json')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual([])

    toggleNativeChatMessageReaction('session-a', 'msg-1', '❤️')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['❤️'])

    toggleNativeChatMessageReaction('session-a', 'msg-1', '❤')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual([])
  })

  it('handles Object.prototype keys safely without colliding', () => {
    toggleNativeChatMessageReaction('constructor', 'toString', '👀')
    expect(getNativeChatMessageReactions('constructor', 'toString')).toEqual(['👀'])

    toggleNativeChatMessageReaction('constructor', 'toString', '👀')
    expect(getNativeChatMessageReactions('constructor', 'toString')).toEqual([])
  })

  it('retains in-memory reactions when localStorage.setItem throws', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })

    toggleNativeChatMessageReaction('session-a', 'msg-1', '👍')
    expect(getNativeChatMessageReactions('session-a', 'msg-1')).toEqual(['👍'])
  })
})

describe('native chat reaction row wiring', () => {
  it('renders pills on assistant rows and removes a pill on click', () => {
    toggleNativeChatMessageReaction('session-a', 'msg-1', '👍')
    const { container } = renderAssistant(assistantMessage, 'session-a')

    expect(container.querySelector('[data-native-chat-reaction-action]')).not.toBeNull()
    const pill = container.querySelector<HTMLButtonElement>('[data-native-chat-reaction-pill]')
    expect(pill?.getAttribute('aria-pressed')).toBe('true')
    expect(pill?.textContent).toContain('👍')

    fireEvent.click(pill!)
    expect(container.querySelector('[data-native-chat-reactions]')).toBeNull()
  })

  it('exposes reaction action on delivered user rows and hides it on unsent rows', () => {
    const delivered = renderUser(userMessage, { scope: 'session-a' })
    expect(delivered.container.querySelector('[data-native-chat-reaction-action]')).not.toBeNull()
    delivered.unmount()

    const unsent = renderUser(userMessage, {
      scope: 'session-a',
      deliveryNotice: { text: 'Message not sent' }
    })
    expect(unsent.container.querySelector('[data-native-chat-reaction-action]')).toBeNull()
    expect(unsent.container.querySelector('[data-native-chat-reactions]')).toBeNull()
  })
})
