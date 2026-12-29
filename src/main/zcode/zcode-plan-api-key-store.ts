import { API_KEY_ENVELOPE_PREFIX, getZcodePlanApiKeyPath } from './zcode-plan-api-key-envelope'
import { hasZcodePlans, readZcodePlanCredentials } from './zcode-plan-list-store'

export { API_KEY_ENVELOPE_PREFIX, getZcodePlanApiKeyPath }

export async function hasZcodePlanApiKey(): Promise<boolean> {
  return hasZcodePlans()
}

/** The primary saved plan's key; falls back to the pre-multi-plan legacy file while it is unmigrated. */
export async function readZcodePlanApiKey(): Promise<string | null> {
  const [primary] = await readZcodePlanCredentials()
  return primary?.apiKey ?? null
}
