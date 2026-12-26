// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatPaneLifetime } from '../../pane/ownership/native-chat-pane-lifetime'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'
import { nativeChatVisualKey } from './native-chat-visual-read-client'
import {
  NATIVE_CHAT_VISUAL_HEADER_HEIGHT,
  NATIVE_CHAT_VISUAL_RESERVED_HEIGHT,
  rememberVisualHeight
} from './NativeChatVisualFrame'

afterEach(() => {
  cleanup()
})

it('uses remembered visual height plus header and frame padding for hidden placeholders without mounting iframes', () => {
  const owner = {
    target: { kind: 'local' as const },
    sessionId: 'session-visual-height',
    worktreeId: 'wt-1',
    tabId: 'tab-1'
  }
  const rememberedFile = 'remembered.html'
  const key = nativeChatVisualKey({
    target: owner.target,
    sessionId: owner.sessionId,
    file: rememberedFile
  })
  rememberVisualHeight(key, 420)

  const rememberedView = render(
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible={false} conversationKey={owner.sessionId}>
        <NativeChatInlineVisual owner={owner} file={rememberedFile} title="Remembered" />
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )
  expect(rememberedView.container.querySelectorAll('iframe').length).toBe(0)
  // Includes the 24px vertical padding (`p-3`) around the live visual frame.
  expect(rememberedView.getByRole('status').style.height).toBe(
    `${420 + NATIVE_CHAT_VISUAL_HEADER_HEIGHT + 24}px`
  )
  rememberedView.unmount()

  const coldView = render(
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible={false} conversationKey={owner.sessionId}>
        <NativeChatInlineVisual owner={owner} file="cold.html" title="Cold" />
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )
  expect(coldView.container.querySelectorAll('iframe').length).toBe(0)
  expect(coldView.getByRole('status').style.height).toBe(`${NATIVE_CHAT_VISUAL_RESERVED_HEIGHT}px`)
})
