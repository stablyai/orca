export type TerminalProfile = {
  agent: 'codex' | 'claude'
  name: string
  config: string
}

const profileName = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/

export function terminalProfileArgs(profile: TerminalProfile): string | undefined {
  if (
    !profile ||
    typeof profile.name !== 'string' ||
    !profileName.test(profile.name) ||
    typeof profile.config !== 'string'
  ) {
    return
  }
  if (profile.agent === 'codex' && profileName.test(profile.config)) {
    return `--profile ${profile.config}`
  }
  // A relative settings file could let a checkout supply Claude's endpoint and hooks.
  if (
    profile.agent === 'claude' &&
    /^(?:[A-Za-z]:)?\/[\p{L}\p{N}_. /-]+\.json$/u.test(profile.config) &&
    !profile.config.startsWith('//') &&
    !profile.config.includes('/../')
  ) {
    return `--settings "${profile.config}"`
  }
  return undefined
}

export function resolveTerminalProfile(
  selector: string,
  profiles: readonly TerminalProfile[] = []
) {
  const matches = profiles.filter((p) => p && `${p.agent}@${p.name}` === selector)
  if (matches.length !== 1) {
    return
  }
  const profile = matches[0]
  const agentArgs = terminalProfileArgs(profile)
  return agentArgs ? { agent: profile.agent, agentArgs } : undefined
}
