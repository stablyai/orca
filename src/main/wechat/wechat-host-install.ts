// Lazy host installer for WeChat iLink: loads zero service modules and opens zero files until a
// WeChat bot is configured or setup starts.
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { defaultWechatCredentialStorePath } from './wechat-credential-store'
import type { WechatHostService, WechatHostServiceDeps } from './wechat-host-service'
export type { WechatHostService } from './wechat-host-service'
import { onWechatConnectorSwitched, wechatConnectorOn } from './wechat-switch'

export type InstallWechatHostOptions = {
  deps: WechatHostServiceDeps
  onInstance: (service: WechatHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    WechatHostService: new (deps: WechatHostServiceDeps) => WechatHostService
  }>
}

export type InstalledWechatHost = InstalledLocalConnectorHost<WechatHostService>

export function installWechatHost(options: InstallWechatHostOptions): InstalledWechatHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? wechatConnectorOn
  const load = options.loadService ?? (() => import('./wechat-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ??
    defaultWechatCredentialStorePath(options.deps.userDataPath)

  return installLocalConnectorHost({
    tag: 'wechat',
    isEnabled,
    hasConfiguredRecords: () => options.deps.getBots().some((b) => (b.wechatBots?.length ?? 0) > 0),
    credentialFilePath,
    createService: async () => {
      const { WechatHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    // The off switch: pollers stop when it flips off and come back when it flips on.
    watchEnabled: onWechatConnectorSwitched
  })
}
