import { describe, expect, it, vi } from 'vitest'
import {
  TAB_CONTAINER_WIDTH_CLASSES,
  TAB_ICON_ONLY_CONTAINER_WIDTH_CLASSES
} from './tab-width-rules'
import { useTabStripSlotProps } from './use-tab-strip-slot-props'

vi.mock('../../tab-group/drag/tab-drag-context', () => ({ useTabDragActive: () => false }))

describe('useTabStripSlotProps', () => {
  it('keeps the content-sized tab width by default', () => {
    const { className } = useTabStripSlotProps('tab-1', false)

    expect(className).toContain(TAB_CONTAINER_WIDTH_CLASSES)
    // Rename classes carry a `has-[…]:flex-none` variant, so match whole class tokens.
    expect(className.split(' ')).not.toContain(TAB_ICON_ONLY_CONTAINER_WIDTH_CLASSES)
  })

  it('shrink-wraps an icon-only tab instead of growing it to the shared width', () => {
    const { className } = useTabStripSlotProps('tab-1', false, true)

    expect(className).toContain(TAB_ICON_ONLY_CONTAINER_WIDTH_CLASSES)
    expect(className).not.toContain('min-w-[88px]')
  })

  // An active icon-only tab still docks at the strip edge.
  it('still docks an active icon-only tab', () => {
    expect(useTabStripSlotProps('tab-1', true, true)['data-active-tab-dock']).toBe('')
  })
})
