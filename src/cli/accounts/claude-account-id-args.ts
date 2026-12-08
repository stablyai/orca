/** `args` with `--account=<id>` last, so a printed recovery command replays by the resolved id. The
 *  parser keeps an option's last value and an `=` value takes no other token, so this holds
 *  wherever the typed `--account` stood and whether it took a value; typed `--account=` forms are
 *  dropped, and a spaced one is left as typed for the parser to read the same way again. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  return [...args.filter((arg) => !arg.startsWith('--account=')), `--account=${accountId}`]
}
