/** Terminal panes always carry a reserved title row so header actions never overlap row-one TUI content; ephemeral inline terminals omit it. */
export function showsPaneHeaders(args: { showSplitButton?: boolean }): boolean {
  return args.showSplitButton !== false
}
