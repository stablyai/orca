// Lazy host installer for WeCom: loads no SDK, service or socket until a BotID is configured.
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { defaultWeComCredentialStorePath } from './wecom-credential-store'
import type { WeComHostService, WeComHostServiceDeps } from './wecom-host-service'
export type { WeComHostService } from './wecom-host-service'
import { onWeComConnectorSwitched, weComConnectorOn } from './wecom-switch'

export type InstallWeComHostOptions = {
  deps: WeComHostServiceDeps
  onInstance: (service: WeComHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    WeComHostService: new (deps: WeComHostServiceDeps) => WeComHostService
  }>
}

export type InstalledWeComHost = InstalledLocalConnectorHost<WeComHostService>

export function installWeComHost(options: InstallWeComHostOptions): InstalledWeComHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? weComConnectorOn
  const load = options.loadService ?? (() => import('./wecom-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ?? defaultWeComCredentialStorePath(options.deps.userDataPath)

  return installLocalConnectorHost({
    tag: 'wecom',
    isEnabled,
    hasConfiguredRecords: () =>
      options.deps.getBots().some((bot) => (bot.wecomBots?.length ?? 0) > 0),
    credentialFilePath,
    ...(options.deps.wsUrl ? { endpointOverride: options.deps.wsUrl } : {}),
    createService: async () => {
      const { WeComHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    // The off switch: sockets close when it flips off and come back when it flips on.
    watchEnabled: onWeComConnectorSwitched
  })
}
