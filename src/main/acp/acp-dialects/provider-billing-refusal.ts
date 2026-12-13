// ACP errors often omit the HTTP status; billing, entitlement and zero-allowance refusals survive in
// the provider's words and never reset on a timer.
const PROVIDER_BILLING_REFUSALS = [
  /\b(?:insufficient[ _-]?(?:balance|quota|credits?|account funds)|credit limit exceeded|payment required|account invoice is overdue|billing_(?:error|not_configured)|deactivated_workspace|usage_not_included)\b/i,
  /\bplease add or update your payment method to continue\b/i,
  /\b(?:GLM Coding Plan|enterprise) package has expired\b/i,
  /\byour current subscription plan does not yet include access to\b/i,
  /\bx-ratelimit-limit-[a-z0-9-]+:\s*0(?![\d.])/i
]

/** Whether a provider's words refuse for billing or plan entitlement rather than a resetting limit. */
export function isProviderBillingRefusal(text: string): boolean {
  return PROVIDER_BILLING_REFUSALS.some((pattern) => pattern.test(text))
}
