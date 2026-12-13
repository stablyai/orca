// Lazy host installer for DingTalk: loads zero service/Stream modules and opens zero files until a
// robot is configured or setup starts.
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { defaultDingTalkCredentialStorePath } from './dingtalk-credential-store'
import type { DingTalkHostService, DingTalkHostServiceDeps } from './dingtalk-host-service'
import { dingtalkConnectorOn, onDingTalkConnectorSwitched } from './dingtalk-switch'

export type { DingTalkHostService } from './dingtalk-host-service'

export type InstallDingTalkHostOptions = {
  deps: DingTalkHostServiceDeps
  onInstance: (service: DingTalkHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    DingTalkHostService: new (deps: DingTalkHostServiceDeps) => DingTalkHostService
  }>
}

export type InstalledDingTalkHost = InstalledLocalConnectorHost<DingTalkHostService>

export function installDingTalkHost(options: InstallDingTalkHostOptions): InstalledDingTalkHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? dingtalkConnectorOn
  const load = options.loadService ?? (() => import('./dingtalk-host-service'))
  return installLocalConnectorHost({
    tag: 'dingtalk',
    isEnabled,
    hasConfiguredRecords: () =>
      options.deps.getBots().some((b) => (b.dingtalkApps?.length ?? 0) > 0),
    credentialFilePath: () =>
      options.deps.credentialStore?.path ??
      defaultDingTalkCredentialStorePath(options.deps.userDataPath),
    endpointOverride: options.deps.apiBaseUrl,
    createService: async () => {
      const { DingTalkHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    watchEnabled: onDingTalkConnectorSwitched
  })
}
