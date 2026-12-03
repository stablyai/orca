export type CanvasPoint = { x: number; y: number }
export type CanvasBox = CanvasPoint & { width: number; height: number }

const clearance = 8

export function canvasBoxesOverlap(a: CanvasBox, b: CanvasBox) {
  return (
    a.x < b.x + b.width + clearance &&
    a.x + a.width + clearance > b.x &&
    a.y < b.y + b.height + clearance &&
    a.y + a.height + clearance > b.y
  )
}

function clearSegment(a: CanvasPoint, b: CanvasPoint, boxes: readonly CanvasBox[]) {
  return !boxes.some(
    ({ x, y, width, height }) =>
      Math.min(a.x, b.x) < x + width &&
      Math.max(a.x, b.x) > x &&
      Math.min(a.y, b.y) < y + height &&
      Math.max(a.y, b.y) > y
  )
}

function detour(start: CanvasPoint, end: CanvasPoint, boxes: readonly CanvasBox[]) {
  const x = [
    ...new Set([
      start.x,
      end.x,
      ...boxes.flatMap((box) => [box.x - clearance, box.x + box.width + clearance])
    ])
  ].sort((a, b) => a - b)
  const y = [
    ...new Set([
      start.y,
      end.y,
      ...boxes.flatMap((box) => [box.y - clearance, box.y + box.height + clearance])
    ])
  ].sort((a, b) => a - b)
  const index = (point: CanvasPoint) => x.indexOf(point.x) + y.indexOf(point.y) * x.length
  const point = (cell: number) => ({ x: x[cell % x.length], y: y[Math.floor(cell / x.length)] })
  const first = index(start)
  const last = index(end)
  const previous = new Map([[first, first]])
  const queue = [first]
  for (const cell of queue) {
    if (cell === last) {
      const result = [end]
      for (let step = cell; step !== first;) {
        step = previous.get(step)!
        result.push(point(step))
      }
      return result.toReversed()
    }
    const column = cell % x.length
    const neighbors = [
      column > 0 ? cell - 1 : -1,
      column < x.length - 1 ? cell + 1 : -1,
      cell - x.length,
      cell + x.length
    ]
    const from = point(cell)
    for (const next of neighbors) {
      if (
        next >= 0 &&
        next < x.length * y.length &&
        !previous.has(next) &&
        clearSegment(from, point(next), boxes)
      ) {
        previous.set(next, cell)
        queue.push(next)
      }
    }
  }
  return [start, { x: start.x, y: end.y }, end]
}

export function routeCanvasWire(
  from: CanvasBox,
  to: CanvasBox,
  startY: number,
  endY: number,
  boxes: readonly CanvasBox[],
  channel: number
) {
  const start = { x: from.x + from.width, y: startY }
  const end = { x: to.x, y: endY }
  const exit = { x: start.x + clearance / 2, y: start.y }
  const enter = { x: end.x - clearance / 2, y: end.y }
  const bend = (start.x + end.x) / 2
  const direct = [start, { x: bend, y: start.y }, { x: bend, y: end.y }, end]
  const clear = (points: CanvasPoint[]) =>
    points.every((point, index) => index === 0 || clearSegment(points[index - 1], point, boxes))
  if (exit.x <= enter.x && clear(direct)) {
    return { path: canvasWirePath(direct), bottom: Math.max(startY, endY) }
  }
  const outer = [exit, { x: exit.x, y: channel }, { x: enter.x, y: channel }, enter]
  const routed = clear(outer) ? outer : detour(exit, enter, boxes)
  return {
    path: canvasWirePath([start, ...routed, end]),
    bottom: Math.max(...routed.map(({ y }) => y))
  }
}

function canvasWirePath([first, ...rest]: CanvasPoint[]) {
  return `M ${first.x} ${first.y}${rest.map(({ x, y }) => ` L ${x} ${y}`).join('')}`
}
