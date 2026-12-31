import { readFileSync } from 'node:fs'
import process from 'node:process'
import { isTestOnlySourcePath } from '../../static-analysis/process-boundaries/test-only-source-path.mjs'

/** Growth rules fail only pull requests opened from here on, so work already open is never blocked. */
export const ENFORCED_FROM = '2026-12-26T00:00:00Z'

/** False, so findings only warn, for older pull requests, local runs and any unreadable event. */
export function isGrowthEnforced(from = ENFORCED_FROM, eventPath = process.env.GITHUB_EVENT_PATH) {
  try {
    const event = JSON.parse(readFileSync(eventPath, 'utf8'))
    return Date.parse(event.pull_request.created_at) >= Date.parse(from)
  } catch {
    return false
  }
}

/** Growth rules skip tests, their helpers and generated code. */
export function isGrowthExempt(file) {
  return (
    isTestOnlySourcePath(file) ||
    /(?:^|\/)testing\/|\.generated\.|^resources\/plugins\/declarative\/[^/]+\.mjs$/.test(file)
  )
}
