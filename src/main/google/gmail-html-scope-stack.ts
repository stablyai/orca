// O(1)-amortized HTML5 scope-aware container stack (WHATWG §13.2.4.2) and foreign tag stack.

const SCOPE_BOUNDARIES = new Set(['applet', 'caption', 'marquee', 'object', 'table', 'td', 'th'])
const TABLE_SCOPED_BOUNDARIES = new Set(['caption', 'td', 'th'])
const FOREIGN_TAGS = new Set(['svg', 'math', 'foreignobject', 'desc', 'title'])
const SVG_INTEGRATION_POINTS = new Set(['foreignobject', 'desc', 'title'])

type ScopeFrame = {
  boundary: string | null
  tags: string[]
  counts: Map<string, number>
  tableBoundaryCounts?: Map<string, number>
}

function bump(map: Map<string, number>, key: string, delta: number): void {
  const next = (map.get(key) ?? 0) + delta
  if (next <= 0) {
    map.delete(key)
  } else {
    map.set(key, next)
  }
}

export class HtmlScopeStack {
  private readonly rootTableCounts = new Map<string, number>()
  private readonly frames: ScopeFrame[] = [
    { boundary: null, tags: [], counts: new Map(), tableBoundaryCounts: this.rootTableCounts }
  ]
  private readonly boundaryCounts = new Map<string, number>()
  private readonly tableFrameIndices = [0]

  private activeTableCounts(): Map<string, number> {
    return (
      this.frames[this.tableFrameIndices.at(-1) ?? 0]?.tableBoundaryCounts ?? this.rootTableCounts
    )
  }

  isEmpty(): boolean {
    return this.frames.length === 1 && this.frames[0].tags.length === 0
  }

  isRootOnly(tagName: string): boolean {
    const root = this.frames[0].tags
    return this.frames.length === 1 && root.length === 1 && root[0] === tagName
  }

  push(tagName: string): void {
    const top = this.frames.at(-1)
    if (!top) {
      return
    }
    if (tagName === 'p' && top.tags.at(-1) === 'p') {
      top.tags.pop()
      bump(top.counts, 'p', -1)
    }
    if (!SCOPE_BOUNDARIES.has(tagName)) {
      top.tags.push(tagName)
      bump(top.counts, tagName, 1)
      return
    }
    this.frames.push({
      boundary: tagName,
      tags: [],
      counts: new Map(),
      tableBoundaryCounts: tagName === 'table' ? new Map() : undefined
    })
    if (tagName === 'table') {
      this.tableFrameIndices.push(this.frames.length - 1)
    }
    bump(this.boundaryCounts, tagName, 1)
    if (TABLE_SCOPED_BOUNDARIES.has(tagName)) {
      bump(this.activeTableCounts(), tagName, 1)
    }
  }

  close(tagName: string): void {
    if (!SCOPE_BOUNDARIES.has(tagName)) {
      const top = this.frames.at(-1)
      if (!top?.counts.has(tagName)) {
        return
      }
      for (let popped = top.tags.pop(); popped !== undefined; popped = top.tags.pop()) {
        bump(top.counts, popped, -1)
        if (popped === tagName) {
          return
        }
      }
      return
    }
    const inScope = TABLE_SCOPED_BOUNDARIES.has(tagName)
      ? this.activeTableCounts().has(tagName)
      : this.boundaryCounts.has(tagName)
    if (!inScope) {
      return
    }
    while (this.frames.length > 1) {
      const popped = this.frames.pop()?.boundary
      if (!popped) {
        return
      }
      bump(this.boundaryCounts, popped, -1)
      if (popped === 'table') {
        this.tableFrameIndices.pop()
      } else if (TABLE_SCOPED_BOUNDARIES.has(popped)) {
        bump(this.activeTableCounts(), popped, -1)
      }
      if (popped === tagName) {
        return
      }
    }
  }

  closingTagsHtml(): string {
    const parts: string[] = []
    for (let i = this.frames.length - 1; i >= 0; i -= 1) {
      const { tags, boundary } = this.frames[i]
      for (let j = tags.length - 1; j >= 0; j -= 1) {
        parts.push(`</${tags[j]}>`)
      }
      if (boundary !== null) {
        parts.push(`</${boundary}>`)
      }
    }
    return parts.join('')
  }
}

export class ForeignTagStack {
  private readonly stack: string[] = []
  private readonly counts = new Map<string, number>()

  isActive(): boolean {
    return this.stack.length > 0
  }

  private pop(): string | undefined {
    const popped = this.stack.pop()
    if (popped !== undefined) {
      bump(this.counts, popped, -1)
    }
    return popped
  }

  handleOpen(tagName: string, selfClosing: boolean): boolean {
    const isRootForeign = tagName === 'svg' || tagName === 'math'
    if (this.stack.length === 0 ? !isRootForeign : !FOREIGN_TAGS.has(tagName)) {
      if (this.stack.length === 0) {
        return false
      }
      if (tagName === 'p') {
        while (this.stack.length > 0 && !SVG_INTEGRATION_POINTS.has(this.stack.at(-1) ?? '')) {
          this.pop()
        }
        return this.stack.length > 0
      }
      return true
    }
    if (!selfClosing) {
      this.stack.push(tagName)
      bump(this.counts, tagName, 1)
    }
    return true
  }

  close(tagName: string): void {
    if (!FOREIGN_TAGS.has(tagName) || !this.counts.has(tagName)) {
      return
    }
    while (this.stack.length > 0) {
      if (this.pop() === tagName) {
        return
      }
    }
  }

  closingTagsHtml(): string {
    const parts: string[] = []
    for (let i = this.stack.length - 1; i >= 0; i -= 1) {
      parts.push(`</${this.stack[i] === 'foreignobject' ? 'foreignObject' : this.stack[i]}>`)
    }
    return parts.join('')
  }
}
