import { expect, it } from 'vitest'
import { createMarkupDocument } from './markup-drawing-model'
import { beginDrawGesture, beginEraseGesture, endGesture } from './markup-gesture'
import { markupPointFromEvent } from './useMarkupPointerHandlers'

it('keeps ink drawn on a widened pane inside the copied screenshot and erasable after shrinking', () => {
  const capture = { cssWidth: 480, cssHeight: 360 }
  const point = markupPointFromEvent(
    { clientX: 616, clientY: 165 },
    { left: 16, top: 40, width: 800, height: 450 },
    capture
  )
  const drawing = beginDrawGesture({ doc: createMarkupDocument(), gesture: null }, 1, {
    kind: 'pen',
    id: 'mark',
    color: 'red',
    width: 4,
    points: [point]
  })
  const marked = endGesture(drawing, 1)
  expect(marked.doc.shapes).toMatchObject([{ points: [{ x: 360, y: 100 }] }])

  const eraseAt = markupPointFromEvent(
    { clientX: 205, clientY: 80 },
    { left: 25, top: 30, width: 240, height: 180 },
    capture
  )
  const erasing = beginEraseGesture(marked, 2, eraseAt, () => null)
  const erased = endGesture(erasing, 2)
  expect(erased.doc.shapes).toEqual([])
})
