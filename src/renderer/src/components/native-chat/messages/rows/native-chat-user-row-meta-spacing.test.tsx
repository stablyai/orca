// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  DEFAULT_ROW_TYPOGRAPHY,
  estimateNativeChatRowHeight,
  nativeChatRowContentMetrics
} from '../../viewport/virtualization/native-chat-row-height-estimate'
import { NativeChatAssistantMessageRow } from './NativeChatAssistantMessageRow'
import type { NativeChatDeliveryNotice } from './NativeChatMessageRow'
import {
  NativeChatTranscriptRow,
  type NativeChatTranscriptRowContext
} from './NativeChatTranscriptRow'
import { NativeChatUserMessageRow } from './NativeChatUserMessageRow'

afterEach(() => cleanup())

function renderUserRow(message: NativeChatMessage, deliveryNotice?: NativeChatDeliveryNotice) {
  const content = deriveNativeChatRowContent(message.blocks)
  return render(
    <NativeChatUserMessageRow
      message={message}
      markdown={content.markdown}
      prose={content.prose}
      rowRef={createRef()}
      onRefolded={() => {}}
      {...(deliveryNotice ? { deliveryNotice } : {})}
    />,
    { wrapper: TooltipProvider }
  )
}

const userPrompt: NativeChatMessage = {
  id: 'user-1',
  role: 'user',
  blocks: [{ type: 'text', text: 'Check the spacing below this bubble.' }],
  timestamp: 1_800_000_000_000,
  source: 'transcript'
}

const assistantReply: NativeChatMessage = {
  id: 'assistant-1',
  role: 'assistant',
  blocks: [{ type: 'text', text: 'Earlier reply body.' }],
  timestamp: 1_800_000_005_000,
  source: 'transcript'
}

function renderAssistantRow(message: NativeChatMessage, latestResponse: boolean) {
  const content = deriveNativeChatRowContent(message.blocks)
  return render(
    <NativeChatAssistantMessageRow
      props={{
        message,
        expandSignal: false,
        endsResponse: true,
        latestResponse,
        onScrollMessageToTop: () => {}
      }}
      content={content}
      run={undefined}
      rowRef={createRef()}
      scrollToTop={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
}

it('renders user message footer in-flow without hover-strip positioning', () => {
  const { container } = renderUserRow(userPrompt)
  const rowEl = container.querySelector('[data-native-chat-message-author="user"]')
  const metaEl = container.querySelector('[data-native-chat-find-skip]')

  expect(rowEl?.className).not.toContain('can-hover:pb-3')
  expect(metaEl?.className).toContain('mt-0.5')
  expect(metaEl?.className).toContain('h-6')
  expect(metaEl?.className).toContain('can-hover:opacity-0')
  expect(metaEl?.className).toContain('group-hover:opacity-100')
  expect(metaEl?.className).not.toContain('can-hover:absolute')
  expect(metaEl?.className).not.toContain('-bottom-3')
  expect(metaEl?.className).not.toContain('can-hover:top-full')
})

it('keeps user message footer in-flow when a delivery notice follows', () => {
  const { container } = renderUserRow(userPrompt, { text: 'Message not sent' })
  const rowEl = container.querySelector('[data-native-chat-message-author="user"]')
  const metaEl = container.querySelector('[data-native-chat-find-skip]')

  expect(rowEl?.className).not.toContain('can-hover:pb-3')
  expect(metaEl?.className).toContain('h-6')
  expect(metaEl?.className).not.toContain('can-hover:absolute')
})

it('renders earlier assistant reply footer in-flow with hover/focus reveal', () => {
  const { container } = renderAssistantRow(assistantReply, false)
  const rowEl = container.querySelector('[data-native-chat-message-author="agent"]')
  const controlsEl = container.querySelector('[data-native-chat-reply-actions]')

  expect(rowEl?.className).not.toContain('after:-bottom-4')
  expect(controlsEl?.className).toContain('mt-2')
  expect(controlsEl?.className).toContain('h-5')
  expect(controlsEl?.className).toContain('can-hover:opacity-0')
  expect(controlsEl?.className).toContain('group-hover:opacity-100')
  expect(controlsEl?.className).not.toContain('can-hover:absolute')
  expect(controlsEl?.className).not.toContain('top-full')
  expect(controlsEl?.hasAttribute('data-native-chat-hover-strip')).toBe(false)
})

it('renders no hover-strip :has() band-aid above a NEW divider', () => {
  const context: NativeChatTranscriptRowContext = {
    expandSignal: false,
    revealedDiff: null,
    taskListPredecessors: new Map(),
    expandedTurnIds: new Set(),
    onToggleExpandedTurn: () => {},
    onScrollMessageToTop: () => {},
    onRevealDiff: () => {}
  }
  const { container } = render(
    <NativeChatTranscriptRow
      slot={{
        kind: 'message',
        message: assistantReply,
        turnKey: 'turn-1',
        activeTurnIsWorking: false,
        trailingRun: false,
        receipt: undefined,
        status: undefined,
        folded: false,
        drawsMessage: true,
        turnFolds: false,
        endsResponse: true,
        latestResponse: false,
        turnDiff: undefined,
        estimatedHeight: 52
      }}
      context={context}
      newRowsMarkerBelow
    />,
    { wrapper: TooltipProvider }
  )
  const wrapperEl = container.firstElementChild

  expect(wrapperEl?.className).not.toContain('data-native-chat-hover-strip')
  expect(wrapperEl?.className).not.toContain('has-[')
})

it('charges the unified 28px in-flow user footer in the virtualizer row height estimate', () => {
  const metrics = nativeChatRowContentMetrics(userPrompt, DEFAULT_ROW_TYPOGRAPHY)
  const chrome = { hasReceipt: false, hasStatus: false, hasTurnDiff: false }

  expect(estimateNativeChatRowHeight(metrics, chrome, DEFAULT_ROW_TYPOGRAPHY)).toBe(70)
})
