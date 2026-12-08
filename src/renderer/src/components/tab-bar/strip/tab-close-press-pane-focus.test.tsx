// @vitest-environment happy-dom
import { useRef } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { isFocusKeepingPress } from '@/lib/overlay-interaction/focus-keeping-press'
import { useRegularTerminalInputFocus } from '../../terminal-pane/input/focus/use-regular-terminal-input-focus'
import { SplitPaneLanding } from '../../tab-group/landing/SplitPaneLanding'
import { EditorFileTabCloseButton } from '../editor-tabs/EditorFileTabCloseButton'
import { SortableTabCloseButton } from '../terminal-tabs/SortableTabCloseButton'
import { preventMiddleButtonDefault } from './middle-button-default-guard'

beforeEach(() => {
  Object.defineProperty(window, 'api', { configurable: true, value: { ui: {} } })
})
afterEach(cleanup)

// The terminal the user is typing in, in another pane.
function FocusedTerminal() {
  const containerRef = useRef<HTMLDivElement>(null)
  useRegularTerminalInputFocus({ containerRef })
  return (
    <div ref={containerRef}>
      <textarea className="xterm-helper-textarea" data-testid="terminal-input" />
    </div>
  )
}

// Mirrors TabGroupPanel, which focuses its pane on a press that doesn't keep focus and on focus entering it.
function Pane({ onFocusPane, children }: { onFocusPane: () => void; children: React.ReactNode }) {
  return (
    <div
      onPointerDown={(event) => {
        if (!isFocusKeepingPress(event)) {
          onFocusPane()
        }
      }}
      onFocusCapture={onFocusPane}
    >
      {children}
    </div>
  )
}

function renderBesideFocusedTerminal(pane: React.ReactNode): HTMLElement {
  render(
    <>
      <FocusedTerminal />
      {pane}
    </>
  )
  const terminalInput = screen.getByTestId('terminal-input')
  terminalInput.focus()
  return terminalInput
}

it.each([
  {
    name: 'terminal tab',
    renderButton: (onClose: () => void) => (
      <SortableTabCloseButton tabTitle="t" isActive={false} onClose={onClose} />
    )
  },
  {
    name: 'editor tab',
    renderButton: (onClose: () => void) => (
      <EditorFileTabCloseButton
        fileIsDirty={false}
        showsSelectionChrome={false}
        onClose={onClose}
      />
    )
  },
  {
    name: 'empty pane',
    renderButton: (onClose: () => void) => (
      <TooltipProvider>
        <SplitPaneLanding worktreeId="wt" groupId="g" autoFocus={false} onClosePane={onClose} />
      </TooltipProvider>
    )
  }
])('clicking the $name close button keeps focus in the other pane', ({ renderButton }) => {
  const onFocusPane = vi.fn()
  const onClose = vi.fn()
  const terminalInput = renderBesideFocusedTerminal(
    <Pane onFocusPane={onFocusPane}>{renderButton(onClose)}</Pane>
  )
  const button = screen.getByRole('button', { name: /^Close (tab|pane)/ })

  fireEvent.pointerDown(button, { button: 0 })
  // Why: a prevented mousedown is what keeps the browser from focusing the button.
  expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false)
  fireEvent.click(button)

  expect(onClose).toHaveBeenCalledOnce()
  expect(onFocusPane).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(terminalInput)
})

it('middle-clicking a tab keeps focus in the other pane', () => {
  const onFocusPane = vi.fn()
  const terminalInput = renderBesideFocusedTerminal(
    <Pane onFocusPane={onFocusPane}>
      {/* Mirrors a strip tab: data-tab-id plus the shared middle-button mousedown guard. */}
      <div
        data-tab-id="t"
        data-testid="tab"
        tabIndex={-1}
        onMouseDown={preventMiddleButtonDefault}
      />
    </Pane>
  )
  const tab = screen.getByTestId('tab')

  fireEvent.pointerDown(tab, { button: 1 })
  expect(fireEvent.mouseDown(tab, { button: 1 })).toBe(false)

  expect(onFocusPane).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(terminalInput)
})
