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
import type { NativeChatDeliveryNotice } from './NativeChatMessageRow'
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

it('reserves hover-strip room below a user bubble so its footer clears the next row', () => {
  const { container } = renderUserRow(userPrompt)
  const rowEl = container.querySelector('[data-native-chat-message-author="user"]')
  const metaEl = container.querySelector('[data-native-chat-find-skip]')

  expect(rowEl?.className).toContain('can-hover:pb-3')
  expect(metaEl?.className).toContain('can-hover:-bottom-3')
  expect(metaEl?.className).toContain('can-hover:h-6')
  expect(metaEl?.className).not.toContain('can-hover:top-full')
})

it('does not reserve hover-strip room when a delivery notice sits below the meta row', () => {
  const { container } = renderUserRow(userPrompt, { text: 'Message not sent' })
  const rowEl = container.querySelector('[data-native-chat-message-author="user"]')
  const metaEl = container.querySelector('[data-native-chat-find-skip]')

  expect(rowEl?.className).not.toContain('can-hover:pb-3')
  expect(metaEl?.className).not.toContain('can-hover:absolute')
})

it('charges the 12px hover room in the virtualizer row height estimate', () => {
  const metrics = nativeChatRowContentMetrics(userPrompt, DEFAULT_ROW_TYPOGRAPHY)
  const chrome = { hasReceipt: false, hasStatus: false, hasTurnDiff: false }

  expect(estimateNativeChatRowHeight(metrics, chrome, DEFAULT_ROW_TYPOGRAPHY)).toBe(54)
  expect(
    estimateNativeChatRowHeight(metrics, chrome, { ...DEFAULT_ROW_TYPOGRAPHY, noHover: true })
  ).toBe(68)
})
