import { join } from 'node:path'
import {
  getCodexSessionBackfillStateDirPath,
  getOrcaManagedCodexHomePath,
  resolveOrcaManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import type { CodexSessionBackfillPaths } from './codex-session-backfill-types'

/** Custom CODEX_HOME users need history where their own codex resume looks. */
export function resolveCodexSessionBackfillPaths(
  systemCodexHomePathOverride?: string,
  managedHome = getOrcaManagedCodexHomePath()
): CodexSessionBackfillPaths {
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    managedSessionsRoot: join(managedHome, 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    auditLogPath: join(stateDir, 'audit.jsonl'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
}

export function resolveBackgroundBackfillPaths(systemHome?: string): CodexSessionBackfillPaths {
  return resolveCodexSessionBackfillPaths(systemHome, resolveOrcaManagedCodexHomePath())
}
