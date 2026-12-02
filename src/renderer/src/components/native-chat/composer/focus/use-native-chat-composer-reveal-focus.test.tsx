// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it } from 'vitest'
import { beginActivitySurfaceReveal } from '@/lib/workspace/activation/activity-surface-reveal'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import type { NativeChatComposerHandle } from '../native-chat-composer-types'
import { captureNativeChatComposerFocusIntent } from './native-chat-composer-focus-intent'
import { useNativeChatComposerRevealFocus } from './use-native-chat-composer-reveal-focus'

const tabId = 'test-composer-tab'
const workspaceId = 'activity-chat-fixture'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function selectFixtureChat(worktreeId: string): void {
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: workspaceId,
    tabsByWorktree: { [worktreeId]: [makeTab({ id: tabId, worktreeId, createdAt: 1 })] },
    activeTabIdByWorktree: { [worktreeId]: tabId },
    activeTabTypeByWorktree: { [worktreeId]: 'terminal' },
    settings: { ...getDefaultSettings('/tmp'), floatingTerminalEnabled: true },
    floatingWorkspacePanelOpen: true
  })
}

function focusFrames() {
  const frames: (() => void)[] = []
  return {
    scheduleFrame: (frame: () => void): void => {
      frames.push(frame)
    },
    pending: () => frames.length,
    flush: () => {
      act(() => {
        for (const frame of frames.splice(0)) {
          frame()
        }
      })
    }
  }
}

function Composer({
  visible,
  scheduleFrame,
  floating = false,
  prompt = false,
  worktreeId
}: {
  visible: boolean
  scheduleFrame: (callback: () => void) => void
  floating?: boolean
  prompt?: boolean
  worktreeId?: string
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<NativeChatComposerHandle>({
    focus: () => {
      inputRef.current?.focus()
      return document.activeElement === inputRef.current
    },
    contains: (node) => inputRef.current?.contains(node) ?? false,
    acceptsText: () => true,
    insertAgentReferences: () => false,
    insertTypedText: () => false,
    appendText: () => {},
    handlePasteEvent: () => {},
    pasteFromClipboard: () => {}
  })
  useNativeChatComposerRevealFocus({
    tabId,
    worktreeId,
    rootRef,
    composerRef,
    composerReady: !prompt,
    surfaceReady: prompt,
    isFocusedGroup: true,
    isVisible: visible,
    scheduleFrame
  })
  return (
    <>
      <button type="button">Later control</button>
      <div ref={rootRef} hidden={!visible} data-floating-terminal-panel={floating ? '' : undefined}>
        {prompt ? (
          <div data-native-chat-prompt-card-focus="">
            <button type="button" data-native-chat-prompt-card-focus-target="">
              Answer prompt
            </button>
          </div>
        ) : (
          <input ref={inputRef} aria-label="Composer input" />
        )}
      </div>
    </>
  )
}

it.each(['activity abort', 'Tab'])(
  'leaves later input focus alone when %s interrupts a delivered reclaim',
  (interruption) => {
    const { scheduleFrame, pending, flush } = focusFrames()
    const surface = render(<Composer visible={false} scheduleFrame={scheduleFrame} />)
    const attempt = new AbortController()
    captureNativeChatComposerFocusIntent(attempt.signal).request(tabId)
    surface.rerender(<Composer visible scheduleFrame={scheduleFrame} />)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer input' }))
    expect(pending()).toBeGreaterThan(0)

    const later = screen.getByRole('button', { name: 'Later control' })
    later.focus()
    if (interruption === 'Tab') {
      fireEvent.keyDown(later, { key: 'Tab' })
      expect(attempt.signal.aborted).toBe(false)
    } else {
      attempt.abort()
    }
    flush()
    expect(document.activeElement).toBe(later)
  }
)

it.each([
  { floating: false, alreadyReady: true },
  { floating: false, alreadyReady: false },
  { floating: true, alreadyReady: true },
  { floating: true, alreadyReady: false }
])(
  'allows normal composer focus after a prompt in floating=$floating alreadyReady=$alreadyReady',
  async ({ floating, alreadyReady }) => {
    const worktreeId = floating ? FLOATING_TERMINAL_WORKTREE_ID : workspaceId
    selectFixtureChat(worktreeId)
    const { scheduleFrame, flush } = focusFrames()
    const props = { floating, worktreeId, scheduleFrame }
    const view = render(<Composer {...props} visible={alreadyReady} prompt />)
    const later = screen.getByRole('button', { name: 'Later control' })
    later.focus()
    const attempt = new AbortController()
    const reveal = beginActivitySurfaceReveal(worktreeId, tabId, attempt.signal)
    if (alreadyReady) {
      attempt.abort()
    }
    captureNativeChatComposerFocusIntent(reveal.signal, { floating }).request(tabId)
    reveal.commit()
    if (!alreadyReady) {
      view.rerender(<Composer {...props} visible prompt />)
    }
    expect(document.activeElement).toBe(
      alreadyReady ? later : screen.getByRole('button', { name: 'Answer prompt' })
    )
    await Promise.resolve()

    view.rerender(<Composer {...props} visible />)
    flush()
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer input' }))
  }
)

it.each(['outside abort', 'Tab', 'pointer input'])(
  'preserves the new control across late chat context when %s cancels the Activity focus',
  async (interruption) => {
    selectFixtureChat(workspaceId)
    const { scheduleFrame, flush } = focusFrames()
    const view = render(<Composer visible={false} scheduleFrame={scheduleFrame} />)
    const attempt = new AbortController()
    const reveal = beginActivitySurfaceReveal(workspaceId, tabId, attempt.signal)
    captureNativeChatComposerFocusIntent(reveal.signal).request(tabId)
    reveal.commit()
    const later = screen.getByRole('button', { name: 'Later control' })
    later.focus()
    if (interruption === 'outside abort') {
      attempt.abort()
    } else if (interruption === 'Tab') {
      fireEvent.keyDown(later, { key: 'Tab' })
      expect(attempt.signal.aborted).toBe(false)
    } else {
      fireEvent.pointerDown(later)
      expect(attempt.signal.aborted).toBe(false)
    }
    view.rerender(<Composer visible scheduleFrame={scheduleFrame} />)
    await Promise.resolve()

    view.rerender(<Composer visible worktreeId={workspaceId} scheduleFrame={scheduleFrame} />)
    flush()
    expect(document.activeElement).toBe(later)

    act(() => captureNativeChatComposerFocusIntent().request(tabId))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Composer input' }))
  }
)
