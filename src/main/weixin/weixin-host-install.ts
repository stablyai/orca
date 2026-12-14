// Lazy host installer for personal Weixin: zero modules and zero files until configured or setup starts.
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { defaultWeixinCredentialStorePath } from './weixin-credential-store'
import type { WeixinHostService, WeixinHostServiceDeps } from './weixin-host-service'
export type { WeixinHostService } from './weixin-host-service'
import { weixinConnectorOn } from './weixin-switch'

export type InstallWeixinHostOptions = {
  deps: WeixinHostServiceDeps
  onInstance: (service: WeixinHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    WeixinHostService: new (deps: WeixinHostServiceDeps) => WeixinHostService
  }>
}

export type InstalledWeixinHost = InstalledLocalConnectorHost<WeixinHostService>

export function installWeixinHost(options: InstallWeixinHostOptions): InstalledWeixinHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? weixinConnectorOn
  const load = options.loadService ?? (() => import('./weixin-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ??
    defaultWeixinCredentialStorePath(options.deps.userDataPath)

  return installLocalConnectorHost({
    tag: 'weixin',
    isEnabled,
    hasConfiguredRecords: () =>
      options.deps.getBots().some((bot) => (bot.weixinAccounts?.length ?? 0) > 0),
    credentialFilePath,
    endpointOverride: options.deps.apiBaseUrl,
    createService: async () => {
      const { WeixinHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged
  })
}
