type PositionedHastNode = {
  type?: string
  properties?: Record<string, unknown>
  position?: { start?: { line?: number }; end?: { line?: number } }
  children?: PositionedHastNode[]
}

// Why: Source+Preview sync needs each top-level block's source lines. A distinct attribute keeps this
// apart from the review tools' data-source-line, which only exists on annotated blocks.
export function rehypeMarkdownSyncLines() {
  return (tree: PositionedHastNode): void => {
    for (const child of tree.children ?? []) {
      const start = child.position?.start?.line
      if (child.type !== 'element' || start === undefined) {
        continue
      }
      child.properties = {
        ...child.properties,
        dataSyncLine: start,
        dataSyncEndLine: child.position?.end?.line ?? start
      }
    }
  }
}
