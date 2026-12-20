import type { Text } from 'hast'

type Position = NonNullable<Text['position']>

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
  const at = (index: number): Position['start'] => {
    const before = node.value.slice(0, index)
    const lines = before.split('\n')
    return {
      line: start.line + lines.length - 1,
      column: lines.length === 1 ? start.column + index : lines.at(-1)!.length + 1,
      offset: start.offset! + index
    }
  }
  return { start: at(offset), end: at(offset + length) }
}
