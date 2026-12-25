import { ipcRenderer } from 'electron'
import type { CliInstallStatus } from '../../../shared/cli/cli-install-types'
import type { PreloadApi } from '../../api-types'

export const cliApi = {
  getInstallStatus: (options): Promise<CliInstallStatus> =>
    ipcRenderer.invoke('cli:getInstallStatus', options?.checkPathPrecedence),
  install: (): Promise<CliInstallStatus> => ipcRenderer.invoke('cli:install'),
  remove: (): Promise<CliInstallStatus> => ipcRenderer.invoke('cli:remove'),
  getWslInstallStatus: (args?: {
    distro?: string | null
    wakeWslDistro?: boolean
  }): Promise<CliInstallStatus> => ipcRenderer.invoke('cli:getWslInstallStatus', args),
  installWsl: (args?: { distro?: string | null }): Promise<CliInstallStatus> =>
    ipcRenderer.invoke('cli:installWsl', args),
  removeWsl: (args?: { distro?: string | null }): Promise<CliInstallStatus> =>
    ipcRenderer.invoke('cli:removeWsl', args)
} satisfies PreloadApi['cli']
