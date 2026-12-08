// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SplitPaneLanding } from '../../tab-group/landing/SplitPaneLanding'
import { EditorFileTabCloseButton } from '../editor-tabs/EditorFileTabCloseButton'
import { SortableTabCloseButton } from '../terminal-tabs/SortableTabCloseButton'
import { useTabStripPointerActivation } from './tab-strip-pointer-activation'

afterEach(cleanup)

// Mirrors TabGroupPanel, which focuses its pane on pointerdown and on focus entering it.
function Pane({ onFocusPane, children }: { onFocusPane: () => void; children: React.ReactNode }) {
  return (
    <div onPointerDown={onFocusPane} onFocusCapture={onFocusPane}>
      {children}
    </div>
  )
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
])('clicking the $name close button does not focus its pane', ({ renderButton }) => {
  const onFocusPane = vi.fn()
  const onClose = vi.fn()
  render(<Pane onFocusPane={onFocusPane}>{renderButton(onClose)}</Pane>)
  const button = screen.getByRole('button', { name: /^Close (tab|pane)/ })

  fireEvent.pointerDown(button, { button: 0 })
  // Why: a prevented mousedown is what keeps the browser from focusing the button.
  expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false)
  fireEvent.click(button)

  expect(onClose).toHaveBeenCalledOnce()
  expect(onFocusPane).not.toHaveBeenCalled()
})

function Tab() {
  const { onPointerDown } = useTabStripPointerActivation({ onActivate: () => {} })
  return <div data-testid="tab" onPointerDown={(event) => onPointerDown(event)} />
}

it('middle-clicking a tab does not focus its pane', () => {
  const onFocusPane = vi.fn()
  render(
    <Pane onFocusPane={onFocusPane}>
      <Tab />
    </Pane>
  )

  fireEvent.pointerDown(screen.getByTestId('tab'), { button: 1 })
  expect(onFocusPane).not.toHaveBeenCalled()

  fireEvent.pointerDown(screen.getByTestId('tab'), { button: 0 })
  expect(onFocusPane).toHaveBeenCalledOnce()
})
