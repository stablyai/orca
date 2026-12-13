// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { NativeChatPaneCover } from '../../terminal-pane/chat/NativeChatPaneCover'
import { RetainedPaneHost } from './RetainedPaneHost'

const TERMINAL_CSS = readFileSync(join(import.meta.dirname, '../../../assets/terminal.css'), 'utf8')

type FakePane = Pick<ManagedPane, 'container' | 'terminal'> & {
  canvas: HTMLCanvasElement
  helperTextarea: HTMLTextAreaElement
  focusMock: ReturnType<typeof vi.fn>
}

function installTerminalStylesheet(): void {
  const style = document.createElement('style')
  style.textContent = TERMINAL_CSS
  document.head.append(style)
}

function createPane({ wrapped = true }: { wrapped?: boolean } = {}): FakePane {
  const container = document.createElement('div')
  container.className = 'pane'

  const element = document.createElement('div')
  element.className = 'xterm'

  const screen = document.createElement('div')
  screen.className = 'xterm-screen'

  const canvas = document.createElement('canvas')
  canvas.className = 'xterm-link-layer'

  const helpers = document.createElement('div')
  helpers.className = 'xterm-helpers'

  const helperTextarea = document.createElement('textarea')
  helperTextarea.className = 'xterm-helper-textarea'
  helpers.append(helperTextarea)

  screen.append(canvas, helpers)
  element.append(screen)

  if (wrapped) {
    const xtermContainer = document.createElement('div')
    xtermContainer.className = 'xterm-container'
    xtermContainer.append(element)
    container.append(xtermContainer)
  } else {
    container.append(element)
  }

  document.body.append(container)
  const focusMock = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: NativeChatPaneCover reads only terminal.element and terminal.focus and keys a WeakSet by object identity.
  const terminal = { element, focus: focusMock } as unknown as ManagedPane['terminal']
  return { container, terminal, canvas, helperTextarea, focusMock }
}

const visibility = (element: Element): string => getComputedStyle(element).visibility
const pointerEvents = (element: Element): string => getComputedStyle(element).pointerEvents

function TerminalXterm({ testId }: { testId: string }) {
  return (
    <div className="pane">
      <div className="xterm-container">
        <div className="xterm">
          <div className="xterm-screen">
            <canvas className="xterm-link-layer" data-testid={testId} />
          </div>
        </div>
      </div>
    </div>
  )
}

function SplitOverlayHarness({
  agentVisible,
  agentGroup = 'left',
  roomVisible = false
}: {
  agentVisible: boolean
  agentGroup?: string
  roomVisible?: boolean
}) {
  return (
    <>
      <div data-workspace-surface-id="wt-1">
        <RetainedPaneHost
          worktreeId="wt-1"
          groupId="left"
          isVisible
          data-terminal-overlay-tab-id="term-left"
        >
          <TerminalXterm testId="wt1-left-visible" />
        </RetainedPaneHost>
        <RetainedPaneHost
          worktreeId="wt-1"
          groupId="left"
          isVisible={false}
          measureWhileHidden
          data-terminal-overlay-tab-id="term-left-measured"
        >
          <TerminalXterm testId="wt1-left-measured" />
        </RetainedPaneHost>
        <RetainedPaneHost
          worktreeId="wt-1"
          groupId="right"
          isVisible
          unfocusedSplitGroup
          data-terminal-overlay-tab-id="term-right"
        >
          <TerminalXterm testId="wt1-right" />
        </RetainedPaneHost>
        {roomVisible ? (
          <RetainedPaneHost
            worktreeId="wt-1"
            groupId="right"
            isVisible
            data-room-overlay-tab-id="room-1"
          >
            <div className="xterm">
              <canvas data-testid="room-canvas" />
            </div>
          </RetainedPaneHost>
        ) : null}
      </div>
      <div data-workspace-surface-id="wt-2">
        <RetainedPaneHost
          worktreeId="wt-2"
          groupId="left"
          isVisible
          data-terminal-overlay-tab-id="term-wt2"
        >
          <TerminalXterm testId="wt2-left" />
        </RetainedPaneHost>
      </div>
      {/* Window-level NativeChatSurfaceHost renders outside worktree surface containers. */}
      <RetainedPaneHost
        worktreeId="wt-1"
        groupId={agentGroup}
        isVisible={agentVisible}
        data-structured-agent-session-overlay-tab-id="session-1"
      >
        <div className="xterm">
          <canvas data-testid="chat-canvas" />
        </div>
      </RetainedPaneHost>
    </>
  )
}

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  document.head.replaceChildren()
})

describe('covered xterm WebGL canvas hiding', () => {
  it('hides covered pane canvases and hit targets under NativeChatPaneCover while keeping helper textarea focusable until unmount', () => {
    installTerminalStylesheet()
    const wrapped = createPane({ wrapped: true })
    const direct = createPane({ wrapped: false })
    const sibling = createPane({ wrapped: true })

    const view = render(
      <>
        {createPortal(
          <NativeChatPaneCover pane={wrapped}>
            <div className="xterm">
              <canvas data-testid="cover-inner-canvas" />
            </div>
            <button type="button" data-testid="cover-button">
              Chat input
            </button>
          </NativeChatPaneCover>,
          wrapped.container
        )}
        {createPortal(
          <NativeChatPaneCover pane={direct}>Direct</NativeChatPaneCover>,
          direct.container
        )}
      </>
    )

    expect(wrapped.container.hasAttribute('data-native-chat-covered')).toBe(true)
    expect(direct.container.hasAttribute('data-native-chat-covered')).toBe(true)
    expect(sibling.container.hasAttribute('data-native-chat-covered')).toBe(false)

    expect(visibility(wrapped.canvas)).toBe('hidden')
    expect(pointerEvents(wrapped.canvas)).toBe('none')
    expect(pointerEvents(wrapped.terminal.element!)).toBe('none')
    expect(visibility(wrapped.helperTextarea)).not.toBe('hidden')

    expect(visibility(direct.canvas)).toBe('hidden')
    expect(pointerEvents(direct.canvas)).toBe('none')
    expect(visibility(sibling.canvas)).not.toBe('hidden')
    expect(pointerEvents(sibling.terminal.element!)).not.toBe('none')

    const coverCanvas = document.querySelector('[data-testid="cover-inner-canvas"]')!
    expect(visibility(coverCanvas)).not.toBe('hidden')

    const lateCanvas = document.createElement('canvas')
    wrapped.terminal.element!.querySelector('.xterm-screen')!.append(lateCanvas)
    expect(visibility(lateCanvas)).toBe('hidden')
    expect(pointerEvents(lateCanvas)).toBe('none')

    view.getByTestId('cover-button').focus()
    view.unmount()

    expect(wrapped.container.hasAttribute('data-native-chat-covered')).toBe(false)
    expect(direct.container.hasAttribute('data-native-chat-covered')).toBe(false)
    expect(visibility(wrapped.canvas)).not.toBe('hidden')
    expect(pointerEvents(wrapped.canvas)).not.toBe('none')
    expect(pointerEvents(wrapped.terminal.element!)).not.toBe('none')
    expect(wrapped.focusMock).toHaveBeenCalledTimes(1)
  })

  it('hides same-worktree same-group RetainedPaneHost terminal canvases across separate containers', () => {
    installTerminalStylesheet()
    const view = render(<SplitOverlayHarness agentVisible />)

    const leftVisible = view.getByTestId('wt1-left-visible')
    const leftMeasured = view.getByTestId('wt1-left-measured')
    const rightSibling = view.getByTestId('wt1-right')
    const otherWorktree = view.getByTestId('wt2-left')
    const chatCanvas = view.getByTestId('chat-canvas')

    expect(
      leftVisible.closest('[data-retained-pane-host]')?.hasAttribute('data-retained-pane-covered')
    ).toBe(true)
    expect(visibility(leftVisible)).toBe('hidden')
    expect(pointerEvents(leftVisible)).toBe('none')
    expect(pointerEvents(leftVisible.closest('.xterm')!)).toBe('none')

    expect(leftMeasured.closest('[data-retained-pane-host]')?.hasAttribute('inert')).toBe(true)
    expect(visibility(leftMeasured)).toBe('hidden')
    expect(pointerEvents(leftMeasured)).toBe('none')

    expect(
      rightSibling.closest('[data-retained-pane-host]')?.hasAttribute('data-retained-pane-covered')
    ).toBe(false)
    expect(visibility(rightSibling)).not.toBe('hidden')
    expect(pointerEvents(rightSibling.closest('.xterm')!)).not.toBe('none')

    expect(
      otherWorktree.closest('[data-retained-pane-host]')?.hasAttribute('data-retained-pane-covered')
    ).toBe(false)
    expect(visibility(otherWorktree)).not.toBe('hidden')
    expect(visibility(chatCanvas)).not.toBe('hidden')

    const lateCanvas = document.createElement('canvas')
    leftVisible.closest('.xterm-screen')!.append(lateCanvas)
    expect(visibility(lateCanvas)).toBe('hidden')
    expect(pointerEvents(lateCanvas)).toBe('none')
  })

  it('releases and moves RetainedPaneHost coverage when overlays hide, swap groups, or unmount', () => {
    installTerminalStylesheet()
    const view = render(<SplitOverlayHarness agentVisible agentGroup="left" roomVisible={false} />)

    const leftCanvas = view.getByTestId('wt1-left-visible')
    const rightCanvas = view.getByTestId('wt1-right')
    const leftHost = leftCanvas.closest('[data-retained-pane-host]')!
    const rightHost = rightCanvas.closest('[data-retained-pane-host]')!

    expect(leftHost.hasAttribute('data-retained-pane-covered')).toBe(true)
    expect(rightHost.hasAttribute('data-retained-pane-covered')).toBe(false)

    // Hiding the structured overlay makes it inert and restores the terminal host.
    view.rerender(
      <SplitOverlayHarness agentVisible={false} agentGroup="left" roomVisible={false} />
    )
    expect(leftHost.hasAttribute('data-retained-pane-covered')).toBe(false)
    expect(visibility(leftCanvas)).not.toBe('hidden')
    expect(pointerEvents(leftCanvas.closest('.xterm')!)).not.toBe('none')

    // Reusing a window-level chat slot for another split group moves coverage atomically.
    view.rerender(<SplitOverlayHarness agentVisible agentGroup="right" roomVisible={false} />)
    expect(leftHost.hasAttribute('data-retained-pane-covered')).toBe(false)
    expect(rightHost.hasAttribute('data-retained-pane-covered')).toBe(true)
    expect(visibility(rightCanvas)).toBe('hidden')

    // Unmounting a visible room overlay restores the covered group's canvases.
    view.rerender(<SplitOverlayHarness agentVisible={false} agentGroup="right" roomVisible />)
    expect(rightHost.hasAttribute('data-retained-pane-covered')).toBe(true)
    expect(visibility(view.getByTestId('room-canvas'))).not.toBe('hidden')

    view.rerender(
      <SplitOverlayHarness agentVisible={false} agentGroup="right" roomVisible={false} />
    )
    expect(rightHost.hasAttribute('data-retained-pane-covered')).toBe(false)
    const freshCanvas = document.createElement('canvas')
    rightCanvas.closest('.xterm-screen')!.append(freshCanvas)
    expect(visibility(freshCanvas)).not.toBe('hidden')
    expect(pointerEvents(freshCanvas)).not.toBe('none')
  })
})
