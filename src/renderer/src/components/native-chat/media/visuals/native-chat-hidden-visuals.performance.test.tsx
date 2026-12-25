// @vitest-environment happy-dom
// Perf contract (PR #52724 / waived #52768 finding): hidden chat visuals must unmount
// their iframes and detach window message and editor-save listeners regardless of count (N vs 10N).

import { Activity } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import { ORCA_EDITOR_FILE_SAVED_EVENT } from '@/components/editor/autosave/editor-autosave'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatPaneLifetime } from '../../pane/ownership/native-chat-pane-lifetime'
import { NativeChatInlineVisual } from './NativeChatInlineVisual'

vi.mock('../images/native-chat-image-visibility', () => ({
  observeTranscriptVisibility: (_el: Element, cb: (visible: boolean) => void) => {
    cb(true)
    return () => {}
  }
}))

vi.mock('./native-chat-visual-read-client', () => ({
  nativeChatVisualKey: (id: { sessionId: string; file: string }) =>
    JSON.stringify(['local', id.sessionId, id.file]),
  peekCachedNativeChatVisual: (id: { file: string }) => ({
    path: `/repo/${id.file}`,
    html: '<p>chart</p>',
    revision: `rev-${id.file}`
  }),
  readNativeChatVisual: async (id: { file: string }) => ({
    ok: true,
    document: { path: `/repo/${id.file}`, html: '<p>chart</p>', revision: `rev-${id.file}` }
  }),
  isRetryableNativeChatVisualFailure: () => false
}))

vi.mock('./use-native-chat-visual-theme', () => ({
  useNativeChatVisualTheme: () => ({ colorScheme: 'dark', tokens: {} })
}))

vi.mock('../../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active', () => ({
  useWebviewDragPassthroughActive: () => false
}))

vi.mock('@/components/artifacts/ArtifactPublishButton', () => ({
  ArtifactPublishButton: () => null
}))

function trackWindowListeners(eventTypes: readonly string[]): {
  active: (eventType: string) => number
  restore: () => void
} {
  const byType = new Map(
    eventTypes.map((type) => [type, new Set<EventListenerOrEventListenerObject>()])
  )
  const origAdd = window.addEventListener.bind(window)
  const origRemove = window.removeEventListener.bind(window)
  const addSpy = vi
    .spyOn(window, 'addEventListener')
    .mockImplementation((type, listener, options) => {
      if (listener) {
        byType.get(type)?.add(listener)
      }
      return origAdd(type, listener, options)
    })
  const removeSpy = vi
    .spyOn(window, 'removeEventListener')
    .mockImplementation((type, listener, options) => {
      if (listener) {
        byType.get(type)?.delete(listener)
      }
      return origRemove(type, listener, options)
    })

  return {
    active: (eventType: string) => byType.get(eventType)?.size ?? 0,
    restore: () => {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  }
}

function VisualBatch({ count, isVisible }: { count: number; isVisible: boolean }) {
  const owner = {
    target: { kind: 'local' as const },
    sessionId: 'session-1',
    worktreeId: 'wt-1',
    tabId: 'tab-1'
  }
  return (
    <TooltipProvider>
      <NativeChatPaneLifetime isVisible={isVisible} conversationKey="session-1">
        <Activity mode={isVisible ? 'visible' : 'hidden'}>
          {Array.from({ length: count }, (_, index) => (
            <NativeChatInlineVisual
              key={index}
              owner={owner}
              file={`visual-${index}.html`}
              title={`Visual ${index}`}
            />
          ))}
        </Activity>
      </NativeChatPaneLifetime>
    </TooltipProvider>
  )
}

describe('hidden native-chat visuals perf contract', () => {
  afterEach(() => {
    cleanup()
  })

  it.each([2, 20])(
    'detaches all iframes and message/save listeners when hidden for %i visuals',
    async (count) => {
      const tracked = trackWindowListeners(['message', ORCA_EDITOR_FILE_SAVED_EVENT])
      try {
        const { container, rerender } = render(<VisualBatch count={count} isVisible />)
        await waitFor(() => {
          expect(container.querySelectorAll('iframe').length).toBe(count)
        })
        expect(tracked.active('message')).toBe(count)
        expect(tracked.active(ORCA_EDITOR_FILE_SAVED_EVENT)).toBe(count)

        rerender(<VisualBatch count={count} isVisible={false} />)
        await waitFor(() => {
          expect(container.querySelectorAll('iframe').length).toBe(0)
        })
        expect(tracked.active('message')).toBe(0)
        expect(tracked.active(ORCA_EDITOR_FILE_SAVED_EVENT)).toBe(0)
      } finally {
        tracked.restore()
      }
    }
  )
})
