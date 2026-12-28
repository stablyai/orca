import type { DesktopUsageReading } from '#shared/backend/desktop-http-contract'
import { getMainHttpClient, type MainHttpClient } from '../network/http-client'

export const CLAUDE_OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
export const CODEX_USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage'
export const CODEX_RESET_CREDITS_URL =
  'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits'
export const CODEX_RESET_CREDIT_CONSUME_URL = `${CODEX_RESET_CREDITS_URL}/consume`
export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const LOAD_CODE_ASSIST_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist'
export const RETRIEVE_QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota'
export const MISTRAL_BUDGET_URL = 'https://api.mistral.ai/v1/billing/budget'
export const OPENCODE_GO_USAGE_API_URL = 'https://opencode.ai/zen/go/v1/usage'

// xAI requires the billing endpoint/headers used by Grok CLI.
const GROK_CLI_PROXY_BASE =
  process.env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim().replace(/\/$/, '') ||
  'https://cli-chat-proxy.grok.com/v1'
export const GROK_BILLING_CREDITS_URL = `${GROK_CLI_PROXY_BASE}/billing?format=credits`
// Some unified accounts expose monthly budget only in the default billing view.
export const GROK_BILLING_DEFAULT_URL = `${GROK_CLI_PROXY_BASE}/billing`

/** Fixed addresses main may send a backend's single usage request to. */
export const FIXED_USAGE_URLS: ReadonlySet<string> = new Set([
  CLAUDE_OAUTH_USAGE_URL,
  CODEX_USAGE_URL,
  CODEX_RESET_CREDITS_URL,
  CODEX_RESET_CREDIT_CONSUME_URL,
  DEEPSEEK_BALANCE_URL,
  GOOGLE_TOKEN_URL,
  LOAD_CODE_ASSIST_URL,
  RETRIEVE_QUOTA_URL,
  MISTRAL_BUDGET_URL,
  OPENCODE_GO_USAGE_API_URL,
  GROK_BILLING_CREDITS_URL,
  GROK_BILLING_DEFAULT_URL
])

export type RateLimitHttpClient = MainHttpClient & {
  /** Backend mode only: main runs this work with the same functions normal mode uses. */
  readInMain?<T>(reading: DesktopUsageReading, signal?: AbortSignal): Promise<T>
}

let override: RateLimitHttpClient | null = null

/** Backend mode relays usage requests only; the backend's general HTTP client stays as it is. */
export function setRateLimitHttpClient(client: RateLimitHttpClient | null): void {
  override = client
}

export function getRateLimitHttpClient(): RateLimitHttpClient {
  return override ?? getMainHttpClient()
}

/** Usage from a session cookie needs a desktop browser session, here or in main. */
export function isSessionCookieUsageSupported(): boolean {
  const client = getRateLimitHttpClient()
  return client.partitionSession !== undefined || client.readInMain !== undefined
}
