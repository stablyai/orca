import { expect, it } from 'vitest'
import { commitShape, createMarkupDocument, type MarkupShape } from './markup-drawing-model'
import { beginDrawGesture, beginEraseGesture, endGesture, moveGesture } from './markup-gesture'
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

it('keeps the mark under a clicked one when the click wobbles in a shrunk pane', () => {
  const line = (id: string): MarkupShape => ({
    id,
    kind: 'arrow',
    color: 'red',
    width: 4,
    from: { x: 0, y: 100 },
    to: { x: 480, y: 100 }
  })
  const doc = commitShape(commitShape(createMarkupDocument(), line('under')), line('top'))
  const pressed = beginEraseGesture({ doc, gesture: null }, 1, { x: 200, y: 100 }, () => null)
  const wobbled = moveGesture(pressed, 1, { x: 206, y: 100 }, () => null, { x: 0.5, y: 0.5 })
  expect(endGesture(wobbled, 1).doc.shapes.map((shape) => shape.id)).toEqual(['under'])
})
