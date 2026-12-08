/** `args` with `--account` naming the resolved id, so a printed recovery command replays by it. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  return args.flatMap((arg, index) => {
    if (arg.startsWith('--account=')) {
      return [`--account=${accountId}`]
    }
    // As the parser reads it: a `--account` followed by another option takes no value, so that
    // option stays, and the account the launch sent comes from a later `--account`.
    return index > 0 && args[index - 1] === '--account' && !arg.startsWith('--')
      ? [accountId]
      : [arg]
  })
}
