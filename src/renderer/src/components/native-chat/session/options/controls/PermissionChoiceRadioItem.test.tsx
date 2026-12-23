// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PermissionChoiceRadioItem } from './PermissionChoiceRadioItem'

afterEach(() => {
  // Reset module-level touch modality so a touch test never leaks into subsequent tests.
  fireEvent(window, new PointerEvent('pointerdown', { pointerType: 'mouse' }))
  cleanup()
  vi.restoreAllMocks()
})

function renderMenu(onSelect = vi.fn(), disabled = false) {
  render(
    <TooltipProvider>
      <DropdownMenu>
        <DropdownMenuTrigger>Permissions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="">
            <PermissionChoiceRadioItem
              value="auto"
              description="Reviews approval requests for you"
              disabled={disabled}
              onSelect={onSelect}
            >
              Approve for me
            </PermissionChoiceRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByRole('button', { name: 'Permissions' }), { key: 'ArrowDown' })
  return onSelect
}

it('keeps a disabled row focusable but never selects it', async () => {
  const onSelect = renderMenu(vi.fn(), true)
  const item = await screen.findByRole('menuitemradio', { name: 'Approve for me' })
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.hasAttribute('data-disabled')).toBe(false)
  fireEvent.keyDown(item, { key: 'Enter' })
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.queryByRole('menu')).not.toBeNull()
})

it('closes the menu with one Escape while the tooltip is open', async () => {
  renderMenu()
  const item = await screen.findByRole('menuitemradio', { name: 'Approve for me' })
  item.focus()
  await screen.findByRole('tooltip')
  fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
})

it('reveals the hidden description on first touch tap of a disabled row in a mouse-opened menu', async () => {
  const onSelect = vi.fn()
  render(
    <TooltipProvider>
      <DropdownMenu>
        <DropdownMenuTrigger>Permissions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuRadioGroup value="">
            <PermissionChoiceRadioItem
              value="auto"
              description="Reviews approval requests for you"
              disabled
              onSelect={onSelect}
            >
              Approve for me
            </PermissionChoiceRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )

  const trigger = screen.getByRole('button', { name: 'Permissions' })
  fireEvent(
    trigger,
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' })
  )
  const item = await screen.findByRole('menuitemradio', { name: 'Approve for me' })
  const inlineDescription = item.querySelector('[aria-hidden="true"]')
  expect(inlineDescription?.className).toContain('hidden')
  // Happy-dom does not apply Tailwind media queries, so emulate the hidden inline description.
  if (inlineDescription) {
    const rects: DOMRect[] = []
    const emptyRects: DOMRectList = {
      length: 0,
      item: () => null,
      [Symbol.iterator]: () => rects.values()
    }
    vi.spyOn(inlineDescription, 'getClientRects').mockReturnValue(emptyRects)
  }

  fireEvent(
    item,
    new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' })
  )
  fireEvent(
    item,
    new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerType: 'touch' })
  )
  fireEvent(item, new MouseEvent('click', { bubbles: true, cancelable: true }))

  expect(inlineDescription?.className).not.toContain('hidden')
  expect(onSelect).not.toHaveBeenCalled()
  expect(screen.queryByRole('menu')).not.toBeNull()
})
