/** Share host-local key ownership across IPC/RPC so paired clients save where usage polling runs; remain Electron-free. */
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  mutateLegacyZcodePlan,
  removeZcodePlan,
  selectPrimaryZcodePlan,
  saveZcodePlan,
  summarizeZcodePlans,
  type ZcodePlanSaveInput
} from './zcode-plan-list-store'
import { refuseCredentialSealedElsewhere } from '../credentials/saved-credential-readability'
import { hasZcodeCliPlanCredentials } from '../rate-limits/providers/zcode/zcode-usage-credentials'
import { refreshAfterCredentialChange } from '../rate-limits/service/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { ZcodePlanCredentialsStatus } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateZcodeCredentialState'>

export async function getZcodePlanCredentialsStatus(): Promise<ZcodePlanCredentialsStatus> {
  const plans = await summarizeZcodePlans()
  const primary = plans[0]
  return {
    plans,
    apiKeyConfigured: primary !== undefined,
    zcodeCliConfigured: await hasZcodeCliPlanCredentials(),
    apiKeyProtection: primary?.protection ?? null,
    apiKeyUnreadable: primary?.unreadable
  }
}

/** Reject paired writes when this host cannot open the existing seal; forgetting remains allowed. */
export async function assertZcodePlanOpensHere(id: string | undefined): Promise<void> {
  const plans = await summarizeZcodePlans()
  const plan = id === undefined ? plans[0] : plans.find((entry) => entry.id === id)
  if (plan?.unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('GLM Coding Plan API key')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: string): void {
  agentModelCatalogStore.expireAgent('zcode')
  agentModelCatalogStore.clearAgentUnavailable('zcode', 'notSignedIn')
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateZcodeCredentialState(),
    `[zcode] failed to trigger rate-limit refresh after ${action}:`
  )
}

function readSaveInput(input: unknown): ZcodePlanSaveInput {
  if (!isPlainRecord(input)) {
    throw new Error('GLM Coding Plan input is invalid')
  }
  const { id, label, site, apiKey } = input
  const optionalString = (value: unknown, name: string): string | undefined => {
    if (value === undefined) {
      return undefined
    }
    if (typeof value !== 'string') {
      throw new Error(`GLM Coding Plan ${name} must be a string`)
    }
    return value
  }
  if (site !== undefined && site !== 'zai' && site !== 'bigmodel') {
    throw new Error('GLM Coding Plan site is invalid')
  }
  return {
    id: optionalString(id, 'id'),
    label: optionalString(label, 'label'),
    site,
    apiKey: optionalString(apiKey, 'API key')
  }
}

function assertSummaryOpensHere(summary: { unreadable?: 'sealed-elsewhere' | 'unreadable' }): void {
  if (summary.unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('GLM Coding Plan API key')
  }
}

export async function saveZcodePlanCredential(
  rateLimits: UsageRefresher | null,
  input: unknown,
  target: 'plan' | 'primary' = 'plan',
  options?: { requireOpenSeal?: boolean }
): Promise<ZcodePlanCredentialsStatus> {
  const parsed = readSaveInput(input)
  if (target === 'primary') {
    const { apiKey } = parsed
    if (apiKey === undefined) {
      throw new Error('GLM Coding Plan API key must be a string')
    }
    await mutateLegacyZcodePlan(
      apiKey,
      options?.requireOpenSeal ? assertSummaryOpensHere : undefined
    )
  } else {
    await saveZcodePlan(parsed, {
      assertWritable: options?.requireOpenSeal ? assertSummaryOpensHere : undefined
    })
  }
  refreshAfterChange(rateLimits, 'plan save')
  return getZcodePlanCredentialsStatus()
}

export async function removeZcodePlanCredential(
  rateLimits: UsageRefresher | null,
  id: unknown,
  target: 'plan' | 'primary' = 'plan'
): Promise<ZcodePlanCredentialsStatus> {
  if (target === 'primary') {
    await mutateLegacyZcodePlan(null)
    refreshAfterChange(rateLimits, 'plan removal')
    return getZcodePlanCredentialsStatus()
  }
  if (typeof id !== 'string' || !id) {
    throw new Error('GLM Coding Plan id must be a string')
  }
  await removeZcodePlan(id)
  refreshAfterChange(rateLimits, 'plan removal')
  return getZcodePlanCredentialsStatus()
}

export async function selectZcodePlanCredential(
  rateLimits: UsageRefresher | null,
  id: unknown
): Promise<ZcodePlanCredentialsStatus> {
  if (typeof id !== 'string' || !id) {
    throw new Error('GLM Coding Plan id must be a string')
  }
  await selectPrimaryZcodePlan(id, { assertWritable: assertSummaryOpensHere })
  refreshAfterChange(rateLimits, 'plan selection')
  return getZcodePlanCredentialsStatus()
}
