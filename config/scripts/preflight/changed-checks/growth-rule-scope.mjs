import { readFileSync } from 'node:fs'
import process from 'node:process'
import { isTestOnlySourcePath } from '../../static-analysis/process-boundaries/test-only-source-path.mjs'

/** Growth rules fail only pull requests opened from here on, so work already open is never blocked. */
export const ENFORCED_FROM = '2026-12-26T00:00:00Z'

/** Bundles built by `build-plugin-declarative-runtime.mjs`: minified, so each rebuild renames functions. */
const GENERATED_DECLARATIVE_BUNDLE =
  /(?:^|\/)resources\/plugins\/declarative\/(?:orca-runtime|orca-testing|orca-test-hooks|orca-test-register)\.mjs$/

/** False, so findings only warn, for older pull requests, local runs and any unreadable event. */
export function isGrowthEnforced(eventPath = process.env.GITHUB_EVENT_PATH) {
  try {
    const event = JSON.parse(readFileSync(eventPath, 'utf8'))
    return Date.parse(event.pull_request.created_at) >= Date.parse(ENFORCED_FROM)
  } catch {
    return false
  }
}

/** Growth rules skip tests, their helpers and generated code. */
export function isGrowthExempt(file) {
  return (
    isTestOnlySourcePath(file) ||
    GENERATED_DECLARATIVE_BUNDLE.test(file) ||
    /(?:^|\/)testing\/|\.generated\./.test(file)
  )
}
