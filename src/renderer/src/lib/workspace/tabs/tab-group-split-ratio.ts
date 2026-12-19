/** First child's rendered flex share; focus geometry must match it to pick visual neighbors. */
export function getTabGroupSplitRatio(node: { ratio?: number }): number {
  return node.ratio ?? 0.5
}
