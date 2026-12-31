import { isKeepAwakeBlockedByTeam } from './keep-awake-team-policy'
import { holdPowerSaveBlocker } from './power-save-blocker-hold'
import { holdWindowsAwakeWithFallback } from './windows-power-request'

export function holdDesktopForBackgroundRun(): () => void {
  if (isKeepAwakeBlockedByTeam()) {
    return () => {}
  }
  return process.platform === 'win32'
    ? holdWindowsAwakeWithFallback('An Orca bot is working')
    : holdPowerSaveBlocker('prevent-app-suspension')
}
