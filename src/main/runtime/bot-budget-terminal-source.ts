export function botBudgetTerminalProcessSource(
  ptyId: string,
  incarnationId: string | null | undefined
): string {
  return `terminal-process:${JSON.stringify([ptyId, incarnationId ?? null])}`
}
