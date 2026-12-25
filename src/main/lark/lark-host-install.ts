// Lazy host installer for Feishu/Lark: loads zero service/WS modules and opens zero files until a Lark app is configured or setup starts.
import { botLarkApps } from '../../shared/bot-types'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import {
  createLazyLocalChatActions,
  registerLocalChatActions
} from '../local-connectors/chat-actions'
import { registerContinueInConnectorAdapter } from '../local-connectors/continue-in-connector-contract'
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

export function installLarkHost(options: InstallLarkHostOptions): InstalledLarkHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? larkConnectorOn
  const load = options.loadService ?? (() => import('./lark-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ?? defaultLarkCredentialStorePath(options.deps.userDataPath)

  const unregisterActions = registerLocalChatActions(
    createLazyLocalChatActions(
      'lark',
      (bot) => botLarkApps(bot).length > 0,
      () => import('./lark-actions').then((m) => m.larkChatActions)
    )
  )
  const loadContinueAdapter = () =>
    import('./lark-continue-in-connector').then((m) => m.larkContinueInConnectorAdapter)
  const unregisterContinue = registerContinueInConnectorAdapter({
    channel: 'lark',
    label: 'Feishu / Lark',
    checkAvailable: async (bot, runtime, appId) =>
      (await loadContinueAdapter()).checkAvailable(bot, runtime, appId),
    openAnchorThread: async (input) => (await loadContinueAdapter()).openAnchorThread(input),
    afterLinked: async (input) => (await loadContinueAdapter()).afterLinked?.(input)
  })
  const installed = installLocalConnectorHost({
    tag: 'lark',
    isEnabled,
    hasConfiguredRecords: () => options.deps.getBots().some((b) => (b.larkApps?.length ?? 0) > 0),
    credentialFilePath,
    endpointOverride: options.deps.domainOverride,
    createService: async () => {
      const [{ LarkHostService: ServiceCtor }, { createLarkConversationMirror }] =
        await Promise.all([load(), import('./lark-mirror')])
      const service = new ServiceCtor({ ...options.deps, isEnabled })
      Object.defineProperty(service, 'mirror', {
        value: createLarkConversationMirror(service),
        enumerable: true
      })
      return service
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    // The off switch: sockets close when it flips off and come back when it flips on.
    watchEnabled: onLarkConnectorSwitched
  })
  return {
    ...installed,
    stop: () => {
      unregisterContinue()
      unregisterActions()
      installed.stop()
    }
  }
}
