// Main/orcad gate and loud failure reporting for the test-only layout cache oracle.

import { appendFile } from 'node:fs/promises'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  formatOracleMismatch,
  LAYOUT_CACHE_ORACLE_ENV,
  LAYOUT_CACHE_ORACLE_LOG_ENV,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'

/** Active only when explicitly enabled in the env on the main-owned path. Call sites also gate on e2e/test mode. */
export function isMainLayoutCacheOracleEnabled(): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && process.env[LAYOUT_CACHE_ORACLE_ENV] === '1'
}

export function failMainLayoutCacheOracle(
  check: string,
  context: string,
  diffs: readonly string[]
): never {
  const message = formatOracleMismatch(check, context, diffs)
  console.error(message)
  const logPath = process.env[LAYOUT_CACHE_ORACLE_LOG_ENV]
  if (logPath) {
    void appendFile(
      logPath,
      `${JSON.stringify({ check, context, message, pid: process.pid, at: Date.now() })}\n`,
      'utf8'
    ).catch(() => {
      // Never mask the oracle error if the diagnostic log path cannot be written.
    })
  }
  throw new LayoutCacheOracleError(message)
}
