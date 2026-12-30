// Lazy host installer for WeCom: loads no service module and opens no file until a WeCom bot is linked.
import { botWeComBots } from '#shared/bot-types'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import type { WeComHostService, WeComHostServiceDeps } from './wecom-host-service'
export type { WeComHostService } from './wecom-host-service'
import { defaultWeComCredentialStorePath } from './wecom-credential-store'
import { wecomConnectorOn } from './wecom-switch'

export type InstallWeComHostOptions = {
  deps: WeComHostServiceDeps
  onInstance: (service: WeComHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    WeComHostService: new (deps: WeComHostServiceDeps) => WeComHostService
  }>
}

export type InstalledWeComHost = InstalledLocalConnectorHost<WeComHostService>

export function installWecomHost(options: InstallWeComHostOptions): InstalledWeComHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? wecomConnectorOn
  const load = options.loadService ?? (() => import('./wecom-host-service'))
  return installLocalConnectorHost({
    tag: 'wecom',
    isEnabled,
    hasConfiguredRecords: () => options.deps.getBots().some((b) => botWeComBots(b).length > 0),
    credentialFilePath: () =>
      options.deps.credentialStore?.path ??
      defaultWeComCredentialStorePath(options.deps.userDataPath),
    createService: async () => {
      const { WeComHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged
  })
}
