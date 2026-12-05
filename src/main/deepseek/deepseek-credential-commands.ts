/** Share host-local DeepSeek key ownership across IPC/RPC so paired clients save where usage polling runs; remain Electron-free. */
import {
  clearDeepSeekApiKey,
  deepSeekApiKeyEnvelopeFile,
  getDeepSeekApiKeyProtection,
  hasDeepSeekEnvApiKey,
  hasSavedDeepSeekApiKey,
  saveDeepSeekApiKey
} from './deepseek-api-key-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { refreshAfterCredentialChange } from '../ipc/accounts/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { DeepSeekCredentialsStatus } from '../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateDeepSeekCredentialState'>

export async function getDeepSeekCredentialsStatus(): Promise<DeepSeekCredentialsStatus> {
  const apiKeyConfigured = await hasSavedDeepSeekApiKey()
  return {
    apiKeyConfigured,
    envKeyConfigured: hasDeepSeekEnvApiKey(),
    apiKeyProtection: await getDeepSeekApiKeyProtection(),
    apiKeyUnreadable: apiKeyConfigured ? await apiKeyUnreadable() : undefined
  }
}

async function apiKeyUnreadable(): Promise<ReturnType<typeof savedCredentialUnreadable>> {
  return savedCredentialUnreadable(deepSeekApiKeyEnvelopeFile())
}

/** Reject save when this host cannot open the existing seal; forgetting remains allowed. */
export async function assertDeepSeekApiKeyOpensHere(): Promise<void> {
  if ((await apiKeyUnreadable()) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('DeepSeek API key')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateDeepSeekCredentialState(),
    `[deepseek] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveDeepSeekApiKeyCredential(
  rateLimits: UsageRefresher | null,
  key: unknown
): Promise<DeepSeekCredentialsStatus> {
  if (typeof key !== 'string') {
    throw new Error('DeepSeek API key must be a string')
  }
  await assertDeepSeekApiKeyOpensHere()
  await saveDeepSeekApiKey(key)
  refreshAfterChange(rateLimits, 'save')
  return getDeepSeekCredentialsStatus()
}

export async function clearDeepSeekApiKeyCredential(
  rateLimits: UsageRefresher | null
): Promise<DeepSeekCredentialsStatus> {
  await clearDeepSeekApiKey()
  refreshAfterChange(rateLimits, 'clear')
  return getDeepSeekCredentialsStatus()
}
