// Lazy host installer for Telegram: loads zero modules and opens zero files until configured or setup starts.
import { botTelegramBots } from '#shared/bot-types'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import {
  createLazyLocalChatActions,
  registerLocalChatActions
} from '../local-connectors/chat-actions'
import { defaultTelegramCredentialStorePath } from './telegram-credential-store'
import type { TelegramHostService, TelegramHostServiceDeps } from './telegram-host-service'
export type { TelegramHostService } from './telegram-host-service'
import { onTelegramConnectorSwitched, telegramConnectorOn } from './telegram-switch'

export type InstallTelegramHostOptions = {
  deps: TelegramHostServiceDeps
  onInstance: (service: TelegramHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    TelegramHostService: new (deps: TelegramHostServiceDeps) => TelegramHostService
  }>
}

export type InstalledTelegramHost = InstalledLocalConnectorHost<TelegramHostService>

export function installTelegramHost(options: InstallTelegramHostOptions): InstalledTelegramHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? telegramConnectorOn
  const load = options.loadService ?? (() => import('./telegram-host-service'))
  const credentialFilePath = () =>
    options.deps.credentialStore?.path ??
    defaultTelegramCredentialStorePath(options.deps.userDataPath)

  const unregisterActions = registerLocalChatActions(
    createLazyLocalChatActions(
      'telegram',
      (bot) => botTelegramBots(bot).length > 0,
      () => import('./telegram-actions').then((m) => m.telegramChatActions)
    )
  )
  const installed = installLocalConnectorHost({
    tag: 'telegram',
    isEnabled,
    hasConfiguredRecords: () =>
      options.deps.getBots().some((b) => (b.telegramBots?.length ?? 0) > 0),
    credentialFilePath,
    endpointOverride: options.deps.apiBaseUrl,
    createService: async () => {
      const { TelegramHostService: ServiceCtor } = await load()
      return new ServiceCtor({ ...options.deps, isEnabled })
    },
    onInstance: options.onInstance,
    onStateChanged: options.deps.onStateChanged,
    // The off switch: pollers close when it flips off and come back when it flips on.
    watchEnabled: isEnabled === telegramConnectorOn ? onTelegramConnectorSwitched : undefined
  })
  return {
    ...installed,
    stop: async () => {
      unregisterActions()
      await installed.stop()
    }
  }
}
