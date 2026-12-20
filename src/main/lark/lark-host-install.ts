// Lazy host installer for Feishu/Lark: loads zero service/WS modules and opens zero files until a Lark app is configured or setup starts.
import { botLarkApps } from '../../shared/bot-types'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import { registerLocalChatActions, type LocalChatActions } from '../local-connectors/chat-actions'
import { matchesLarkWakingRef } from './lark-action-refs'
import { defaultLarkCredentialStorePath } from './lark-credential-store'
import type { LarkHostService, LarkHostServiceDeps } from './lark-host-service'
export type { LarkHostService } from './lark-host-service'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'

export type InstallLarkHostOptions = {
  deps: LarkHostServiceDeps
  onInstance: (service: LarkHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    LarkHostService: new (deps: LarkHostServiceDeps) => LarkHostService
  }>
}

export type InstalledLarkHost = InstalledLocalConnectorHost<LarkHostService>

function createLazyLarkChatActions(): LocalChatActions {
  const load = () => import('./lark-actions').then((m) => m.larkChatActions)
  return {
    source: 'lark',
    supportsWakingReact: true,
    places: async (bot, runtime) =>
      botLarkApps(bot).length === 0 ? [] : (await load()).places(bot, runtime),
    capabilities: async (bot, runtime) =>
      botLarkApps(bot).length === 0 ? null : (await load()).capabilities(bot, runtime),
    matchesWakingTarget: matchesLarkWakingRef,
    act: async (input, context) => (await load()).act(input, context)
  }
}

export function installLarkHost(options: InstallLarkHostOptions): InstalledLarkHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? larkConnectorOn
  const load = options.loadService ?? (() => import('./lark-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ?? defaultLarkCredentialStorePath(options.deps.userDataPath)

  const unregisterActions = registerLocalChatActions(createLazyLarkChatActions())
  const installed = installLocalConnectorHost({
    tag: 'lark',
    isEnabled,
    hasConfiguredRecords: () => options.deps.getBots().some((b) => (b.larkApps?.length ?? 0) > 0),
    credentialFilePath,
    endpointOverride: options.deps.domainOverride,
    createService: async () => {
      const { LarkHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    // The off switch: sockets close when it flips off and come back when it flips on.
    watchEnabled: onLarkConnectorSwitched
  })
  return {
    ...installed,
    stop: () => {
      unregisterActions()
      installed.stop()
    }
  }
}
