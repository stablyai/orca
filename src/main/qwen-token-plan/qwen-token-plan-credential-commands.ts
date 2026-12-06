/** Share host-local cookie ownership across IPC/RPC so paired clients save where usage polling runs; remain Electron-free. */
import {
  clearQwenTokenPlanCookie,
  getQwenTokenPlanCookieProtection,
  hasQwenTokenPlanCookie,
  qwenTokenPlanCookieEnvelopeFile,
  saveQwenTokenPlanCookie
} from './qwen-token-plan-cookie-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { refreshAfterCredentialChange } from '../ipc/accounts/credential-change-rate-limit-refresh'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { QwenTokenPlanCredentialsStatus } from '../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateQwenTokenPlanCredentialState'>

export async function getQwenTokenPlanCredentialsStatus(): Promise<QwenTokenPlanCredentialsStatus> {
  const cookieConfigured = await hasQwenTokenPlanCookie()
  return {
    cookieConfigured,
    cookieProtection: await getQwenTokenPlanCookieProtection(),
    cookieUnreadable: cookieConfigured ? await cookieUnreadable() : undefined
  }
}

async function cookieUnreadable(): Promise<ReturnType<typeof savedCredentialUnreadable>> {
  return savedCredentialUnreadable(qwenTokenPlanCookieEnvelopeFile())
}

/** Reject save when this host cannot open the existing seal; forgetting remains allowed. */
export async function assertQwenTokenPlanCookieOpensHere(): Promise<void> {
  if ((await cookieUnreadable()) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('QwenCloud Cookie header')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateQwenTokenPlanCredentialState(),
    `[qwen-token-plan] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveQwenTokenPlanCookieCredential(
  rateLimits: UsageRefresher | null,
  cookie: unknown
): Promise<QwenTokenPlanCredentialsStatus> {
  if (typeof cookie !== 'string') {
    throw new Error('QwenCloud Cookie header must be a string')
  }
  await assertQwenTokenPlanCookieOpensHere()
  await saveQwenTokenPlanCookie(cookie)
  refreshAfterChange(rateLimits, 'save')
  return getQwenTokenPlanCredentialsStatus()
}

export async function clearQwenTokenPlanCookieCredential(
  rateLimits: UsageRefresher | null
): Promise<QwenTokenPlanCredentialsStatus> {
  await clearQwenTokenPlanCookie()
  refreshAfterChange(rateLimits, 'clear')
  return getQwenTokenPlanCredentialsStatus()
}
