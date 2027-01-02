// Centralize release tag families so workflows/listing scripts admit new families consistently.

const NUMBER = '(?:0|[1-9][0-9]*)'
const VERSION = `${NUMBER}\\.${NUMBER}\\.${NUMBER}`

/** The stable desktop tag as a bash `[[ =~ ]]` pattern, for workflows that gate inline. */
export const DESKTOP_STABLE_TAG_SHELL_PATTERN =
  '^v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$'

export const DESKTOP_STABLE_TAG = new RegExp(DESKTOP_STABLE_TAG_SHELL_PATTERN)
export const DESKTOP_RC_TAG = new RegExp(`^v${VERSION}-rc\\.${NUMBER}(?:\\.[0-9A-Za-z]+)?$`)
// mobile-ios-symbols-v holds only the source maps and dSYMs of an iOS build.
export const MOBILE_TAG = new RegExp(`^mobile(?:-android|-ios-symbols)?-v${VERSION}$`)

/** The agent state rules bundle, one release per rules engine and channel, updated in place. */
const AGENT_STATE_RULES_TAG = /^agent-state-rules-engine-[1-9][0-9]*-(?:next|stable)$/

export function isAgentStateRulesTag(tag) {
  return AGENT_STATE_RULES_TAG.test(tag)
}

export function agentStateRulesTag(engineVersion, channel) {
  const tag = `agent-state-rules-engine-${engineVersion}-${channel}`
  if (!isAgentStateRulesTag(tag)) {
    throw new Error(`not an agent state rules tag: ${tag}`)
  }
  return tag
}

/** The remote WSL hosts policy, one release per channel, updated in place. */
export const WSL_HOSTS_POLICY_TAGS = {
  next: 'wsl-hosts-policy-next',
  stable: 'wsl-hosts-policy-stable'
}

export function isWslHostsPolicyTag(tag) {
  return Object.values(WSL_HOSTS_POLICY_TAGS).includes(tag)
}
