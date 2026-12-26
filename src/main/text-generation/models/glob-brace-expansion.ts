/** Offsets of the `{` that have a `}`; any other `{` is a literal character. */
function closedBraceOffsets(glob: string): Set<number> {
  const open: number[] = []
  const closed = new Set<number>()
  for (const { 0: token, index } of glob.matchAll(/\\.|[{}]/gs)) {
    if (token === '{') {
      open.push(index)
    } else if (token === '}') {
      closed.add(open.pop() ?? -1)
    }
  }
  return closed
}

/** Expands `{a,b}` groups, nested ones too. Null when that takes more than `limit` globs. */
export function expandGlobBraces(glob: string, limit: number): string[] | null {
  const closed = closedBraceOffsets(glob)
  const groups: { prefixes: string[]; alternatives: string[] }[] = []
  let current = ['']
  for (const { 0: token, index } of glob.matchAll(/\\.|[{},]|[^\\{},]+|\\/gs)) {
    const group = groups.at(-1)
    if (token === '{' && closed.has(index)) {
      groups.push({ prefixes: current, alternatives: [] })
      current = ['']
    } else if (group && (token === ',' || token === '}')) {
      const alternatives = [...group.alternatives, ...current]
      if (alternatives.length * group.prefixes.length > limit) {
        return null
      }
      if (token === ',') {
        group.alternatives = alternatives
        current = ['']
      } else {
        groups.pop()
        current = group.prefixes.flatMap((prefix) => alternatives.map((text) => prefix + text))
      }
    } else {
      current = current.map((text) => text + token)
    }
  }
  return current
}
