import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'

// Use the environment port for plain Node hosts. Keep userData/logs on macOS
// because Electron’s logs path would strand existing bundles.
function getUserDataDir(): string {
  if (hasAppEnvironment()) {
    return getAppEnvironment().getPath('userData')
  }
  const home = homedir()
  if (platform() === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Orca')
  }
  if (platform() === 'win32') {
    return join(process.env.APPDATA?.trim() || home, 'Orca')
  }
  // Mirror Electron's Linux userData, which follows an absolute XDG_CONFIG_HOME.
  return join(
    resolveAbsoluteDirOverride(process.env.XDG_CONFIG_HOME, join(home, '.config')),
    'Orca'
  )
}

export function getLogsDirectory(): string {
  return join(getUserDataDir(), 'logs')
}

export function getTraceFilePath(): string {
  return join(getLogsDirectory(), 'main.trace.ndjson')
}

export function getOrcadTraceFilePath(): string {
  return join(getLogsDirectory(), 'orcad.trace.ndjson')
}

export function getDaemonLogFilePath(): string {
  return join(getLogsDirectory(), 'daemon.log')
}
