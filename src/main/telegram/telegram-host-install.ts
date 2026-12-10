// Lazy host installer for Telegram: loads zero modules and opens zero files until configured or setup starts.
import type { TelegramHostService, TelegramHostServiceDeps } from './telegram-host-service'
import { telegramConnectorOn } from './telegram-switch'

export type InstallTelegramHostOptions = {
  deps: TelegramHostServiceDeps
  onInstance: (service: TelegramHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    TelegramHostService: new (deps: TelegramHostServiceDeps) => TelegramHostService
  }>
}

export type InstalledTelegramHost = {
  stop: () => void
  ensureStarted: () => Promise<TelegramHostService | null>
}

export function installTelegramHost(options: InstallTelegramHostOptions): InstalledTelegramHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? telegramConnectorOn
  const load = options.loadService ?? (() => import('./telegram-host-service'))
  let stopped = false
  let instance: TelegramHostService | null = null
  let activating: Promise<TelegramHostService | null> | null = null

  const activate = (): Promise<TelegramHostService | null> => {
    if (stopped || !isEnabled()) {
      return Promise.resolve(null)
    }
    if (instance) {
      return Promise.resolve(instance)
    }
    if (!activating) {
      let created: TelegramHostService | undefined
      activating = load()
        .then(async ({ TelegramHostService: ServiceCtor }) => {
          if (stopped || !isEnabled()) {
            return null
          }
          created = new ServiceCtor({ ...options.deps, isEnabled })
          await created.start()
          if (stopped || !isEnabled()) {
            created.stop()
            return null
          }
          instance = created
          options.onInstance(created)
          return created
        })
        .catch((error: unknown) => {
          console.warn('[telegram] failed to initialize host service', error)
          created?.stop()
          return null
        })
        .finally(() => {
          activating = null
        })
    }
    return activating
  }
  if (isEnabled() && options.deps.getBots().some((b) => (b.telegramBots?.length ?? 0) > 0)) {
    void activate()
  }
  return {
    ensureStarted: activate,
    stop: () => {
      stopped = true
      const current = instance
      instance = null
      if (current) {
        options.onInstance(null)
        current.stop()
      }
    }
  }
}
