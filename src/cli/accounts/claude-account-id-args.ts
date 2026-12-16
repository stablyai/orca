/** `args` with `--account=<id>` appended, so a printed recovery command replays by the resolved id.
 *  No typed token is removed or rewritten, so neither the parser nor a later recovery pass that
 *  strips a flag with its value reads any token differently; an `=` value takes no other token,
 *  and the parser keeps an option's last value, so the appended id wins. */
export function withClaudeAccountIdArgs(args: readonly string[], accountId: string): string[] {
  return [...args, `--account=${accountId}`]
}
