// Share host-local credential commands across IPC/RPC so paired saves reach the usage poller.
import {
  clearXiaomiMimoSessionCookie,
  getXiaomiMimoCookiePath,
  getXiaomiMimoSessionCookieProtection,
  hasXiaomiMimoSessionCookie,
  COOKIE_ENVELOPE_PREFIX,
  saveXiaomiMimoSessionCookie
} from './xiaomi-mimo-cookie-store'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { clearXiaomiMimoSessionCookieJar } from '../rate-limits/providers/xiaomi-mimo/xiaomi-mimo-request-context'
import { refreshAfterCredentialChange } from '../ipc/accounts/credential-change-rate-limit-refresh'
import { getMainHttpClient } from '../network/http-client'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type { XiaomiMimoCredentialsStatus } from '../../shared/agent-accounts/usage-credentials/xiaomi-mimo-credentials-status'

type UsageRefresher = Pick<RateLimitService, 'refresh' | 'invalidateXiaomiMimoCredentialState'>

export async function getXiaomiMimoCredentialsStatus(): Promise<XiaomiMimoCredentialsStatus> {
  const cookieConfigured = await hasXiaomiMimoSessionCookie()
  return {
    configured: cookieConfigured,
    cookieConfigured,
    cookieProtection: cookieConfigured ? await getXiaomiMimoSessionCookieProtection() : null,
    sessionCookieSupported: getMainHttpClient().partitionSession !== undefined,
    cookieUnreadable: cookieConfigured ? await cookieUnreadable() : undefined
  }
}

async function cookieUnreadable(): Promise<ReturnType<typeof savedCredentialUnreadable>> {
  return savedCredentialUnreadable({
    path: getXiaomiMimoCookiePath(),
    envelopePrefix: COOKIE_ENVELOPE_PREFIX,
    legacyRaw: true
  })
}

/** Refuse unreadable saved credentials; forgetting remains available. */
export async function assertXiaomiMimoCredentialOpensHere(): Promise<void> {
  const unreadable = await cookieUnreadable()
  if (unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('Xiaomi MiMo session cookie')
  }
}

function refreshAfterChange(rateLimits: UsageRefresher | null, action: 'save' | 'clear'): void {
  refreshAfterCredentialChange(
    rateLimits,
    (service) => service.invalidateXiaomiMimoCredentialState(),
    `[xiaomi-mimo] failed to trigger rate-limit refresh after ${action}:`
  )
}

export async function saveXiaomiMimoSessionCookieCredential(
  rateLimits: UsageRefresher | null,
  cookie: unknown
): Promise<XiaomiMimoCredentialsStatus> {
  // IPC/RPC values remain untrusted despite the declared type.
  if (typeof cookie !== 'string') {
    throw new Error('Xiaomi MiMo session cookie must be a string')
  }
  // Cookie acquisition requires a desktop browser session; refuse unusable credentials elsewhere.
  if (getMainHttpClient().partitionSession === undefined) {
    throw new Error(
      'Xiaomi MiMo session cookies need the Orca desktop app on this computer. Save the cookie from the MiMo console.'
    )
  }
  await saveXiaomiMimoSessionCookie(cookie)
  refreshAfterChange(rateLimits, 'save')
  return getXiaomiMimoCredentialsStatus()
}

export async function clearXiaomiMimoSessionCookieCredential(
  rateLimits: UsageRefresher | null
): Promise<XiaomiMimoCredentialsStatus> {
  await clearXiaomiMimoSessionCookie()
  refreshAfterChange(rateLimits, 'clear')
  try {
    await clearXiaomiMimoSessionCookieJar()
  } catch (error) {
    console.error('[xiaomi-mimo] failed to clear session cookie jar after credential clear:', error)
  }
  return getXiaomiMimoCredentialsStatus()
}
