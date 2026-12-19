// Keep space for labels and inline edits, even several folders into a narrow pane.
export function fileExplorerIndent(depth: number): string {
  const widthShare = (48 * depth) / (depth + 5)
  return `min(${8 + depth * 16}px, calc(8px + ${widthShare}%))`
}
