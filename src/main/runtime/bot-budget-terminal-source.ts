export function botBudgetTerminalProcessSource(
  ptyId: string,
  incarnationId: string | null | undefined
): string {
  return `terminal-process:${JSON.stringify([ptyId, incarnationId ?? null])}`
}

export class BotBudgetTerminalProcessSources {
  private readonly legacyProcesses = new WeakMap<object, string>()

  constructor(private readonly runtimeId: string) {}

  of(
    pty: { readonly ptyId: string; readonly incarnationId: string | null },
    generation: number
  ): string {
    let incarnation = pty.incarnationId ?? this.legacyProcesses.get(pty)
    if (!incarnation) {
      incarnation = `runtime:${this.runtimeId}:${generation}`
      this.legacyProcesses.set(pty, incarnation)
    }
    return botBudgetTerminalProcessSource(pty.ptyId, incarnation)
  }
}
