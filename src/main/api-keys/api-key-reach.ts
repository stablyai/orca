import type { ApiKeyEntry, ApiKeyFields } from '../../shared/api-keys/api-keys-types'
import { apiKeyEnvName, checkApiKeyFields } from '../../shared/api-keys/api-key-validation'
import { apiKeyLimitsWidened } from '../../shared/api-keys/api-key-use-limits'

/** `ask` is the default, so it is stored as absent, as saved logins store it. */
export function withoutAskAccess<T extends { agentAccess: { mode: string } }>(
  fields: T
): Omit<T, 'agentAccess'> | T {
  if (fields.agentAccess.mode !== 'ask') {
    return fields
  }
  const { agentAccess: _ask, ...rest } = fields
  return rest
}

/**
 * Whether saving `input` over `current` changes where the key may go or who may use it without asking:
 * its hosts, how it is attached, its env (the variable it goes in included, which a new name moves
 * when no env name is set), or its agent access; or lets agents do more with it: a
 * method added, or a higher or no daily limit. Settings asks the owner first, as it does for a saved
 * login's agent access. Narrowing the methods or the limit does not ask.
 */
export function apiKeyReachChanged(current: ApiKeyEntry, input: ApiKeyFields): boolean {
  const checked = checkApiKeyFields(input)
  if (!checked.ok) {
    return false
  }
  const reach = (
    fields: Omit<ApiKeyFields, 'agentAccess'> & {
      agentAccess?: ApiKeyFields['agentAccess']
    }
  ): string =>
    canonicalJson([
      fields.allowedHosts,
      fields.attach,
      fields.envAllowed,
      envSlot(fields),
      fields.agentAccess ?? { mode: 'ask' }
    ])
  return (
    reach(current) !== reach(withoutAskAccess(checked.fields)) ||
    apiKeyLimitsWidened(current, checked.fields)
  )
}

/**
 * Whether two copies of a key have the same reach and limits: the fields `apiKeyReachChanged` weighs.
 * The usage count and timestamps change on every use, so they are left out.
 */
export function sameApiKeyReach(a: ApiKeyEntry, b: ApiKeyEntry): boolean {
  const reach = (entry: ApiKeyEntry): string =>
    canonicalJson([
      entry.allowedHosts,
      entry.attach,
      entry.envAllowed,
      envSlot(entry),
      entry.agentAccess ?? { mode: 'ask' },
      entry.allowedMethods,
      entry.dailyLimit
    ])
  return reach(a) === reach(b)
}

/** The variable an env-allowed key goes in; a key kept out of env weighs only its stored env name. */
function envSlot(fields: { name: string; envAllowed: boolean; envName?: string }): string | null {
  return fields.envAllowed ? apiKeyEnvName(fields) : (fields.envName ?? null)
}

/** JSON with object keys sorted, so two equal values read from different places compare equal. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)))
      : inner
  )
}
