/** Split panes each carry a derived-title header; an expanded or isolated pane reads like a single pane. */
export function showsSplitPaneHeaders(args: {
  paneCount: number
  expandedPaneId: number | null
  isolatedPaneKey: string | null
}): boolean {
  return args.paneCount > 1 && args.expandedPaneId === null && args.isolatedPaneKey === null
}
