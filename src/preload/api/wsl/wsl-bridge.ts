import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'
import { WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'

export const wslApi = {
  isAvailable: (): Promise<boolean> => ipcRenderer.invoke('wsl:isAvailable'),
  listDistros: (): Promise<string[]> => ipcRenderer.invoke('wsl:listDistros'),
  confirmUnregisteredDistro: (distro: string): Promise<boolean> =>
    ipcRenderer.invoke(WSL_CONFIRM_UNREGISTERED_DISTRO_CHANNEL, distro),
  resolveMappedDrivePath: (path: string): Promise<string | null> =>
    ipcRenderer.invoke('wsl:resolveMappedDrivePath', path),
  resolveDriveMountPaths: (distro, paths): Promise<Record<string, string>> =>
    ipcRenderer.invoke('wsl:resolveDriveMountPaths', distro, paths)
} satisfies PreloadApi['wsl']
