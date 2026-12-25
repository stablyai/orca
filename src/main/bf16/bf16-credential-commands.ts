/** Share host-local bf16.ai key ownership across IPC/RPC so paired clients save where usage polling runs; remain Electron-free. */
import type { Bf16CredentialsStatus } from '#shared/agent-accounts/usage-credentials/bf16-credentials-status'
import {
  clearBf16ApiKey,
  bf16ApiKeyEnvelopeFile,
  getBf16ApiKeyProtection,
  hasBf16EnvApiKey,
  hasSavedBf16ApiKey,
  saveBf16ApiKey
} from './bf16-api-key-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { refreshAfterCredentialChange } from '../ipc/accounts/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateBf16CredentialState'>

export async function getBf16CredentialsStatus(): Promise<Bf16CredentialsStatus> {
  const apiKeyConfigured = await hasSavedBf16ApiKey()
  return {
    apiKeyConfigured,
    envKeyConfigured: hasBf16EnvApiKey(),
    apiKeyProtection: await getBf16ApiKeyProtection(),
    apiKeyUnreadable: apiKeyConfigured ? await apiKeyUnreadable() : undefined
  }
}

async function apiKeyUnreadable(): Promise<ReturnType<typeof savedCredentialUnreadable>> {
  return savedCredentialUnreadable(bf16ApiKeyEnvelopeFile())
}

/** Reject save when this host cannot open the existing seal; forgetting remains allowed. */
export async function assertBf16ApiKeyOpensHere(): Promise<void> {
  if ((await apiKeyUnreadable()) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('bf16.ai API key')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateBf16CredentialState(),
    `[bf16] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveBf16ApiKeyCredential(
  rateLimits: UsageRefresher | null,
  key: unknown
): Promise<Bf16CredentialsStatus> {
  if (typeof key !== 'string') {
    throw new Error('bf16.ai API key must be a string')
  }
  await saveBf16ApiKey(key)
  refreshAfterChange(rateLimits, 'save')
  return getBf16CredentialsStatus()
}

export async function clearBf16ApiKeyCredential(
  rateLimits: UsageRefresher | null
): Promise<Bf16CredentialsStatus> {
  await clearBf16ApiKey()
  refreshAfterChange(rateLimits, 'clear')
  return getBf16CredentialsStatus()
}
