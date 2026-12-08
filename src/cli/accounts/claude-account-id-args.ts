/** `args` replaying by the resolved id `accountId`. Each typed `--account=` form is swapped in
 *  place, so every token keeps its boundaries and the parser reads the command the same way; when
 *  the last typed account token is not one of those (a spaced or valueless `--account`, or none),
 *  `--account=<id>` is appended, since the parser keeps an option's last value. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  const assignment = `--account=${accountId}`
  const replayed = args.map((arg) => (arg.startsWith('--account=') ? assignment : arg))
  const last = replayed.findLast((arg) => arg === '--account' || arg.startsWith('--account='))
  return last === assignment ? replayed : [...replayed, assignment]
}
