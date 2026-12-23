import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'

/** Cline's sessions root: CLINE_SESSION_DATA_DIR > CLINE_DATA_DIR > CLINE_DIR > ~/.cline. */
export function resolveClineSessionsDir(): string {
  const clineDir = resolveAbsoluteDirOverride(process.env.CLINE_DIR, join(homedir(), '.cline'))
  const clineDataDir = resolveAbsoluteDirOverride(
    process.env.CLINE_DATA_DIR,
    join(clineDir, 'data')
  )
  return resolveAbsoluteDirOverride(
    process.env.CLINE_SESSION_DATA_DIR,
    join(clineDataDir, 'sessions')
  )
}
