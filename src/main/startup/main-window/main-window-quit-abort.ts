import { syncNotchAgentStatus } from './notch-desktop-lifecycle'
import { abortMainProcessQuit } from '../quit/main-process-quit'

export function abortMainWindowQuit(): void {
  abortMainProcessQuit()
  syncNotchAgentStatus()
}
