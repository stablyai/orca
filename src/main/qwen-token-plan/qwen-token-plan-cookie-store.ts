import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { normalizeQwenTokenPlanCookieHeader } from './qwen-token-plan-cookie-header'

export const QWEN_TOKEN_PLAN_COOKIE_ENVELOPE_PREFIX = 'orca-qwen-token-plan-cookie:v1:'

const cookieStore = createEncryptedApiKeyFileStore({
  fileName: 'qwen-token-plan-cookie.enc',
  envelopePrefix: QWEN_TOKEN_PLAN_COOKIE_ENVELOPE_PREFIX,
  providerLabel: 'QwenCloud Token Plan',
  logScope: 'qwen-token-plan'
})

export function qwenTokenPlanCookieEnvelopeFile() {
  return cookieStore.envelopeFile()
}

export function hasQwenTokenPlanCookie(): Promise<boolean> {
  return cookieStore.has()
}

export function getQwenTokenPlanCookieProtection() {
  return cookieStore.protection()
}

export async function saveQwenTokenPlanCookie(cookie: string): Promise<void> {
  if (/[\r\n]/.test(cookie)) {
    throw new Error('QwenCloud Cookie header must be a single line')
  }
  const normalized = normalizeQwenTokenPlanCookieHeader(cookie)
  if (!normalized) {
    throw new Error('Paste the Cookie header of a request to home.qwencloud.com')
  }
  await cookieStore.save(normalized)
}

export function readQwenTokenPlanCookie(): Promise<string | null> {
  return cookieStore.read()
}

export function clearQwenTokenPlanCookie(): Promise<void> {
  return cookieStore.clear()
}
