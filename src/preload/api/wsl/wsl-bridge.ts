import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../shared/terminal/pty/wsl-slow-start-notice'
import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'

export const wslApi = {
  isAvailable: (): Promise<boolean> => ipcRenderer.invoke('wsl:isAvailable'),
  listDistros: (): Promise<string[]> => ipcRenderer.invoke('wsl:listDistros'),
  confirmUnregisteredDistro: (distro: string): Promise<boolean> =>
    ipcRenderer.invoke(WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL, distro),
  resolveMappedDrivePath: (path: string): Promise<string | null> =>
    ipcRenderer.invoke('wsl:resolveMappedDrivePath', path),
  onSlowStart: (callback: (notice: WslSlowStartNotice) => void): (() => void) =>
    subscribeToIpc(WSL_SLOW_START_CHANNEL, (_event, notice: WslSlowStartNotice) => callback(notice))
} satisfies PreloadApi['wsl']
