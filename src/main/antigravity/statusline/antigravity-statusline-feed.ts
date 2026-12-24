import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readClaudeStatusLineForm } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import {
  ANTIGRAVITY_STATUSLINE_PATHNAME,
  readAntigravityStatusLineUsage
} from '../../../shared/agent-usage/rate-limits/antigravity-statusline-usage'

type Listener = (reading: ProviderRateLimits) => void

// The hook server and the usage service share one process; this hands readings between them.
let listener: Listener | null = null

export function setAntigravityStatusLineListener(next: Listener | null): void {
  listener = next
}

export function publishAntigravityStatusLineReading(reading: ProviderRateLimits): void {
  listener?.(reading)
}

export function maybeHandleAntigravityStatusLine(pathname: string, body: unknown): boolean {
  if (pathname !== ANTIGRAVITY_STATUSLINE_PATHNAME) {
    return false
  }
  ingestAntigravityStatusLineForm(body)
  return true
}

export function ingestAntigravityStatusLineForm(body: unknown): void {
  const form = readClaudeStatusLineForm(body)
  const reading = form ? readAntigravityStatusLineUsage(form.payload, Date.now()) : null
  if (reading) {
    publishAntigravityStatusLineReading(reading)
  }
}
