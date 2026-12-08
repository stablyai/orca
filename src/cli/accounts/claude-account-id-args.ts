/** `args` with `--account` naming the resolved id, so a printed recovery command replays by it. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  return args.flatMap((arg, index) => {
    if (arg.startsWith('--account=')) {
      return [`--account=${accountId}`]
    }
    return index > 0 && args[index - 1] === '--account' ? [accountId] : [arg]
  })
}
