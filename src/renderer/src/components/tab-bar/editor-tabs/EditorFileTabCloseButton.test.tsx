import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EditorFileTabCloseButton } from './EditorFileTabCloseButton'
import { SortableTabCloseButton } from '../terminal-tabs/SortableTabCloseButton'
import { INACTIVE_TAB_CLOSE_BUTTON_CLASSES } from '../strip/drop-indicator'

describe('non-active tab close buttons', () => {
  it('keeps inactive close buttons clickable without pointer-events-none', () => {
    expect(INACTIVE_TAB_CLOSE_BUTTON_CLASSES).not.toContain('pointer-events-none')
  })

  it('closes an inactive editor tab on the first click without bubbling primary presses', () => {
    const onClose = vi.fn()
    const onParentPointerDown = vi.fn()
    const onParentMouseDown = vi.fn()

    render(
      <div onPointerDown={onParentPointerDown} onMouseDown={onParentMouseDown}>
        <EditorFileTabCloseButton
          fileIsDirty={false}
          isPinned={false}
          showsSelectionChrome={false}
          onClose={onClose}
        />
      </div>
    )

    const button = screen.getByRole('button', { name: 'Close tab' })
    expect(button.className).toContain('relative z-10')
    expect(button.className).not.toContain('pointer-events-none')

    fireEvent.pointerDown(button, { button: 0 })
    fireEvent.mouseDown(button, { button: 0 })
    fireEvent.click(button)

    expect(onParentPointerDown).not.toHaveBeenCalled()
    expect(onParentMouseDown).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes an inactive sortable tab on the first click without bubbling primary presses', () => {
    const onClose = vi.fn()
    const onParentPointerDown = vi.fn()
    const onParentMouseDown = vi.fn()

    render(
      <div onPointerDown={onParentPointerDown} onMouseDown={onParentMouseDown}>
        <SortableTabCloseButton
          tabTitle="diff.ts"
          isActive={false}
          isPinned={false}
          onClose={onClose}
        />
      </div>
    )

    const button = screen.getByRole('button', { name: 'Close tab diff.ts' })
    expect(button.className).not.toContain('pointer-events-none')

    fireEvent.pointerDown(button, { button: 0 })
    fireEvent.mouseDown(button, { button: 0 })
    fireEvent.click(button)

    expect(onParentPointerDown).not.toHaveBeenCalled()
    expect(onParentMouseDown).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
