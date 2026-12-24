import type { Text } from 'hast'

type Position = NonNullable<Text['position']>

const lineStartsByNode = new WeakMap<Text, number[]>()

function lineStarts(node: Text): number[] {
  let starts = lineStartsByNode.get(node)
  if (!starts) {
    starts = [0]
    for (let at = node.value.indexOf('\n'); at !== -1; at = node.value.indexOf('\n', at + 1)) {
      starts.push(at + 1)
    }
    lineStartsByNode.set(node, starts)
  }
  return starts
}

/** The source range of `length` characters at `offset` in a text node, when the node maps one to one onto its source. */
export function textSlicePosition(
  node: Text,
  offset: number,
  length: number
): Position | undefined {
  const { start, end } = node.position ?? {}
  if (
    start?.offset === undefined ||
    end?.offset === undefined ||
    end.offset - start.offset !== node.value.length
  ) {
    return undefined
  }
  const starts = lineStarts(node)
  const at = (index: number): Position['start'] => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= index) {
        low = mid
      } else {
        high = mid - 1
      }
    }
    return {
      line: start.line + low,
      column: low === 0 ? start.column + index : index - starts[low] + 1,
      offset: start.offset! + index
    }
  }
  return { start: at(offset), end: at(offset + length) }
}
