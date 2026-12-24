import { expect, it } from 'vitest'
import { getNextSidebarResizeWidth } from './useSidebarResize'

it('leaves a section squeezed under its minimum alone unless the drag grows it', () => {
  const at = (clientX: number): number =>
    getNextSidebarResizeWidth({
      clientX,
      startX: 100,
      startWidth: 68,
      deltaSign: 1,
      minWidth: 88,
      maxWidth: 300
    })
  expect(at(100)).toBe(68)
  expect(at(60)).toBe(68)
  expect(at(140)).toBe(108)
})
