const INLINE_TAGS = new Set(
  'a b bdi bdo cite code del em i ins kbd mark q rp rt ruby s samp small span strike strong sub sup time tt u var wbr'.split(
    ' '
  )
)

// The worker counts occurrences and the DOM highlights them in the same order.
export function collectMarkdownPreviewTextRuns<N, T>(
  root: N,
  describe: (node: N) => { text: T } | { tag: string; children: Iterable<N> } | null,
  consume: (parts: T[]) => void
): void {
  let parts: T[] = []
  function flush(): void {
    if (parts.length) {
      consume(parts)
      parts = []
    }
  }
  function visit(node: N): void {
    const value = describe(node)
    if (!value) {
      flush()
      return
    }
    if ('text' in value) {
      parts.push(value.text)
      return
    }
    const block = !INLINE_TAGS.has(value.tag)
    if (block) {
      flush()
    }
    for (const child of value.children) {
      visit(child)
    }
    if (block) {
      flush()
    }
  }
  visit(root)
  flush()
}
