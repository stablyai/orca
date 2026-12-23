import { app } from 'electron'
import { isLinuxWaylandSession } from '../../../shared/app-lifecycle/launch/linux-wayland-session'

export function isCurrentLinuxWaylandSession(): boolean {
  return isLinuxWaylandSession({
    platform: process.platform,
    env: process.env,
    ozonePlatform:
      process.platform === 'linux' ? app.commandLine.getSwitchValue('ozone-platform') : ''
  })
}
