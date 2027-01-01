import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import {
  createLazyLocalChatActions,
  registerLocalChatActions
} from '../local-connectors/chat-actions'
import { botWeComBots } from '#shared/bot-types'
import { defaultWeComCredentialStorePath } from './wecom-credential-store'
import type { WeComHostApi, WeComHostDeps } from './wecom-host-api'
import { wecomConnectorOn, onWeComConnectorSwitched } from './wecom-switch'

export type InstalledWeComHost = InstalledLocalConnectorHost<WeComHostApi>

export type InstallWeComHostOptions = {
  deps: WeComHostDeps
  onInstance: (service: WeComHostApi | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{ WeComHostService: new (deps: WeComHostDeps) => WeComHostApi }>
}

export function installWeComHost(options: InstallWeComHostOptions): InstalledWeComHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? wecomConnectorOn
  const load = options.loadService ?? (() => import('./wecom-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ?? defaultWeComCredentialStorePath(options.deps.userDataPath)

  const unregisterActions = registerLocalChatActions(
    createLazyLocalChatActions(
      'wecom',
      (bot) => botWeComBots(bot).length > 0,
      () => import('./wecom-actions').then((m) => m.wecomChatActions)
    )
  )
  const installed = installLocalConnectorHost<WeComHostApi>({
    tag: 'wecom',
    isEnabled,
    hasConfiguredRecords: () => options.deps.getBots().some((b) => (b.wecomBots?.length ?? 0) > 0),
    credentialFilePath,
    createService: async () => {
      const { WeComHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    watchEnabled: onWeComConnectorSwitched
  })
  return {
    ...installed,
    stop: () => {
      unregisterActions()
      installed.stop()
    }
  }
}
