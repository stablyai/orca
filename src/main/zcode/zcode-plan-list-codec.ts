import { isPlainRecord } from '#shared/validation/plain-record'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import {
  decodeZcodePlanApiKeyEnvelope,
  encodeZcodePlanApiKeyEnvelope,
  zcodePlanApiKeyEnvelopeProtection
} from './zcode-plan-api-key-envelope'

export type ZcodePlanRecord = {
  id: string
  label: string
  site: ZcodePlanSite
  /** Same envelope format as the legacy single-key file. */
  apiKey: string
}

export type ZcodePlanListFile = { version: 1; plans: ZcodePlanRecord[] }

export const isZcodePlanSite = (value: unknown): value is ZcodePlanSite =>
  value === 'zai' || value === 'bigmodel'

export function parseZcodePlanListFile(text: string): ZcodePlanListFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('GLM Coding Plan list is malformed')
  }
  if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.plans)) {
    throw new Error('GLM Coding Plan list is malformed')
  }
  const records: ZcodePlanRecord[] = []
  for (const plan of parsed.plans) {
    if (
      !isPlainRecord(plan) ||
      typeof plan.id !== 'string' ||
      !plan.id ||
      records.some((record) => record.id === plan.id) ||
      typeof plan.label !== 'string' ||
      typeof plan.apiKey !== 'string' ||
      !plan.apiKey ||
      !isZcodePlanSite(plan.site)
    ) {
      throw new Error('GLM Coding Plan list is malformed')
    }
    records.push({ id: plan.id, label: plan.label, site: plan.site, apiKey: plan.apiKey })
  }
  return { version: 1, plans: records }
}

export function sealPlaintextZcodePlans(file: ZcodePlanListFile, store: SecretStore): boolean {
  let changed = false
  for (const plan of file.plans) {
    if (zcodePlanApiKeyEnvelopeProtection(plan.apiKey) !== 'plaintext') {
      continue
    }
    const { payload } = decodeZcodePlanApiKeyEnvelope(Buffer.from(plan.apiKey))
    const key = payload.toString('utf8')
    const sealed = store.encryptString(key)
    if (!key || store.decryptString(sealed) !== key) {
      throw new Error('GLM Coding Plan key did not read back')
    }
    plan.apiKey = encodeZcodePlanApiKeyEnvelope('encrypted', sealed)
    changed = true
  }
  return changed
}
