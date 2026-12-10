/** Share host-local OpenRouter key ownership across IPC/RPC so paired clients save where usage polling runs; remain Electron-free. */
import {
  clearOpenRouterApiKey,
  getOpenRouterApiKeyProtection,
  hasOpenRouterEnvApiKey,
  hasSavedOpenRouterApiKey,
  openRouterApiKeyEnvelopeFile,
  saveOpenRouterApiKey
} from './openrouter-api-key-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { refreshAfterCredentialChange } from '../ipc/accounts/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { OpenRouterCredentialsStatus } from '../../shared/agent-accounts/usage-credentials/openrouter-credentials-status'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateOpenRouterCredentialState'>

export async function getOpenRouterCredentialsStatus(): Promise<OpenRouterCredentialsStatus> {
  const apiKeyConfigured = await hasSavedOpenRouterApiKey()
  return {
    apiKeyConfigured,
    envKeyConfigured: hasOpenRouterEnvApiKey(),
    apiKeyProtection: await getOpenRouterApiKeyProtection(),
    apiKeyUnreadable: apiKeyConfigured ? await apiKeyUnreadable() : undefined
  }
}

async function apiKeyUnreadable(): Promise<ReturnType<typeof savedCredentialUnreadable>> {
  return savedCredentialUnreadable(openRouterApiKeyEnvelopeFile())
}

/** Reject save when this host cannot open the existing seal; forgetting remains allowed. */
export async function assertOpenRouterApiKeyOpensHere(): Promise<void> {
  if ((await apiKeyUnreadable()) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('OpenRouter API key')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateOpenRouterCredentialState(),
    `[openrouter] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveOpenRouterApiKeyCredential(
  rateLimits: UsageRefresher | null,
  key: unknown
): Promise<OpenRouterCredentialsStatus> {
  if (typeof key !== 'string') {
    throw new Error('OpenRouter API key must be a string')
  }
  await assertOpenRouterApiKeyOpensHere()
  await saveOpenRouterApiKey(key)
  refreshAfterChange(rateLimits, 'save')
  return getOpenRouterCredentialsStatus()
}

export async function clearOpenRouterApiKeyCredential(
  rateLimits: UsageRefresher | null
): Promise<OpenRouterCredentialsStatus> {
  await clearOpenRouterApiKey()
  refreshAfterChange(rateLimits, 'clear')
  return getOpenRouterCredentialsStatus()
}
