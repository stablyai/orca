const PART_PLAIN = 0
const PART_OTHER = 1

/** Spells literal backtick runs touching inline code delimiters as references so they cannot join its run. */
export function encodeCodeBacktickEdges(parts: string[], partKinds: number[]): void {
  const encodeEdge = (idx: number, side: 'start' | 'end') => {
    const text = parts[idx]!
    const run =
      partKinds[idx] === PART_PLAIN && text ? text.match(side === 'start' ? /^`+/ : /`+$/) : null
    if (!run) {
      return
    }
    const spelled = '&#96;'.repeat(run[0].length)
    parts[idx] =
      side === 'start'
        ? spelled + text.slice(run[0].length)
        : text.slice(0, -run[0].length) + spelled
  }
  const adjacent = (start: number, step: 1 | -1): number => {
    for (let i = start + step; i >= 0 && i < parts.length; i += step) {
      if (parts[i]) {
        return i
      }
    }
    return -1
  }
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (!p || partKinds[i] !== PART_OTHER || p[0] !== '`') {
      continue
    }
    let d = 0
    while (p.charCodeAt(d) === 96) {
      d += 1
    }
    if (!p.endsWith('`'.repeat(d))) {
      continue
    }
    const prev = adjacent(i, -1)
    if (prev !== -1) {
      encodeEdge(prev, 'end')
    }
    const next = adjacent(i, 1)
    if (next !== -1) {
      encodeEdge(next, 'start')
    }
  }
}
