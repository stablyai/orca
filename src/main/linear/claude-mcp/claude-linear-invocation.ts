export type ClaudeLinearInvocation = {
  command: string
  prefixArgs: readonly string[]
  env: Record<string, string>
}

let resolveInvocation: (() => Promise<ClaudeLinearInvocation>) | null = null

/** The runtime installs this: only it knows the user's Claude command and selected account. */
export function installClaudeLinearInvocation(
  resolve: () => Promise<ClaudeLinearInvocation>
): void {
  resolveInvocation = resolve
}

export function claudeLinearInvocation(): Promise<ClaudeLinearInvocation> {
  return resolveInvocation
    ? resolveInvocation()
    : Promise.reject(new Error('No Claude Code launch is installed'))
}
