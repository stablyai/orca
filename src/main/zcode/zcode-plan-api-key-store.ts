import { API_KEY_ENVELOPE_PREFIX, getZcodePlanApiKeyPath } from './zcode-plan-api-key-envelope'
import { hasZcodePlans } from './zcode-plan-list-store'

export { API_KEY_ENVELOPE_PREFIX, getZcodePlanApiKeyPath }

export async function hasZcodePlanApiKey(): Promise<boolean> {
  return hasZcodePlans()
}
