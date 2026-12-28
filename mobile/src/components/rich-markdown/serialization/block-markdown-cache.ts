/** Each block's markdown, kept until something inside that block changes. */
export type BlockMarkdownCache = {
  markdownOf: (block: Element, write: () => string) => string
  stop: () => void
}

/** Lets a keystroke in a long note write only the block it changed. */
export function createBlockMarkdownCache(surface: Element): BlockMarkdownCache {
  const written = new WeakMap<Node, string>()
  const forget = (records: readonly MutationRecord[]) => {
    for (const record of records) {
      for (
        let node: Node | null = record.target;
        node && node !== surface;
        node = node.parentNode
      ) {
        written.delete(node)
      }
    }
  }
  const observer = new MutationObserver(forget)
  observer.observe(surface, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true
  })
  return {
    markdownOf: (block, write) => {
      // Edits from this same task have not reached the observer's callback yet.
      forget(observer.takeRecords())
      const known = written.get(block)
      if (known !== undefined) {
        return known
      }
      const markdown = write()
      written.set(block, markdown)
      return markdown
    },
    stop: () => observer.disconnect()
  }
}
