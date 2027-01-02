// Rewrite rules for the git Orca itself runs on a gateway host (worktree creation, restore fetches):
// set once the host's coordinator set its gateway; terminals and agents never get them from here.

let rewrites: readonly (readonly [key: string, value: string])[] = []

export function setGatewayGitRewrites(
  entries: readonly (readonly [string, string])[] | null
): void {
  rewrites = entries ?? []
}

/** The env with the credential gateway rewrite rules appended after any GIT_CONFIG_* entries it already has. */
export function withGatewayGitRewrites(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (rewrites.length === 0) {
    return env
  }
  const start = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  const next: NodeJS.ProcessEnv = { ...env, GIT_CONFIG_COUNT: String(start + rewrites.length) }
  rewrites.forEach(([key, value], index) => {
    next[`GIT_CONFIG_KEY_${start + index}`] = key
    next[`GIT_CONFIG_VALUE_${start + index}`] = value
  })
  return next
}
