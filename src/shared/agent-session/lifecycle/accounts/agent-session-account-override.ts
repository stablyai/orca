/** A canonical account choice for the session's provider. Absence follows the launch defaults. */
export type AgentSessionAccountOverride = { kind: 'system' } | { kind: 'managed'; id: string }

export function sameAgentSessionAccountOverride(
  left: AgentSessionAccountOverride | null | undefined,
  right: AgentSessionAccountOverride | null | undefined
): boolean {
  if (!left || !right) {
    return !left && !right
  }
  return left.kind === 'system'
    ? right.kind === 'system'
    : right.kind === 'managed' && left.id === right.id
}

export function isAgentSessionAccountOverride(
  value: unknown
): value is AgentSessionAccountOverride {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value.kind === 'system' ||
      (value.kind === 'managed' &&
        'id' in value &&
        typeof value.id === 'string' &&
        value.id.length > 0 &&
        value.id.length <= 200))
  )
}

/** Provider launch resolvers can use this before consulting their project and host defaults. */
export function requestedAgentSessionAccount(
  record: { accountOverride?: AgentSessionAccountOverride | null },
  explicit?: AgentSessionAccountOverride
): AgentSessionAccountOverride | undefined {
  return explicit ?? record.accountOverride ?? undefined
}
