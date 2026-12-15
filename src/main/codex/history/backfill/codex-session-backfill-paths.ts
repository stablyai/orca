import { join } from 'node:path'
import {
  getCodexSessionBackfillStateDirPath,
  getTopoManagedCodexHomePath,
  resolveTopoManagedCodexHomePath,
  getSystemCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import type { CodexSessionBackfillPaths } from './codex-session-backfill-types'

/** Custom CODEX_HOME users need history where their own codex resume looks. */
export function resolveCodexSessionBackfillPaths(systemHome?: string): CodexSessionBackfillPaths {
  return resolveBackgroundBackfillPaths(systemHome, getTopoManagedCodexHomePath())
}

export function resolveBackgroundBackfillPaths(
  systemCodexHomePathOverride?: string,
  managedHome = resolveTopoManagedCodexHomePath()
): CodexSessionBackfillPaths {
  const stateDir = getCodexSessionBackfillStateDirPath()
  return {
    managedSessionsRoot: join(managedHome, 'sessions'),
    systemSessionsRoot: join(systemCodexHomePathOverride || getSystemCodexHomePath(), 'sessions'),
    auditLogPath: join(stateDir, 'audit.jsonl'),
    markerPath: join(stateDir, 'backfill-complete.json')
  }
}
