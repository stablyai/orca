// Main/orcad gate and loud failure reporting for the test-only layout cache oracle.

import { appendFile } from 'node:fs/promises'
import {
  formatOracleMismatch,
  LAYOUT_CACHE_ORACLE_ENV,
  LAYOUT_CACHE_ORACLE_LOG_ENV,
  LayoutCacheOracleError
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'

let oracleEnv: boolean | undefined

/** Active only in e2e/test builds when explicitly enabled in the env on the main-owned path.
 *  Read live in unit tests so focused suites can opt in; latched once in e2e hot loops. */
export function isMainLayoutCacheOracleEnabled(): boolean {
  if (import.meta.env.MODE === 'test') {
    return process.env[LAYOUT_CACHE_ORACLE_ENV] === '1'
  }
  if (import.meta.env.MODE !== 'e2e') {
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
