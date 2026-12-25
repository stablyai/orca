import { syncNotchAgentStatus } from '../../notch/notch-desktop-lifecycle'
import { abortMainProcessQuit } from '../quit/main-process-quit'

export function abortMainWindowQuit(): void {
  abortMainProcessQuit()
  syncNotchAgentStatus()
}
