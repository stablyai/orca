// Main/orcad gate and loud failure reporting for the test-only layout cache oracle.

import { appendFile } from 'node:fs/promises'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  formatOracleMismatch,
  LAYOUT_CACHE_ORACLE_ENV,
  LAYOUT_CACHE_ORACLE_LOG_ENV,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'

let oracleEnv: boolean | undefined

/** Active only in e2e/test builds when explicitly enabled in the env on the main-owned path.
 *  The env is read once: hot loops ask per row, and an env read costs more than the check. */
export function isMainLayoutCacheOracleEnabled(): boolean {
  if (
    !(import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') ||
    !ORCA_LAYOUT_OWNER_IS_MAIN
  ) {
    return false
  }
  oracleEnv ??= process.env[LAYOUT_CACHE_ORACLE_ENV] === '1'
  return oracleEnv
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
