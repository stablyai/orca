// Lazy host installer for Feishu/Lark: imports zero SDK modules and opens zero SQLite files while OFF.
import type { LarkHostService, LarkHostServiceDeps } from './lark-host-service'
import { larkConnectorOn, onLarkConnectorSwitched } from './lark-switch'

export type InstallLarkHostOptions = {
  deps: LarkHostServiceDeps
  onInstance: (service: LarkHostService | null) => void
  isEnabled?: () => boolean
  loadService?: () => Promise<{
    LarkHostService: new (deps: LarkHostServiceDeps) => LarkHostService
  }>
}

export type InstalledLarkHost = {
  stop: () => void
  ensureStarted: () => Promise<LarkHostService | null>
}

export function installLarkHost(options: InstallLarkHostOptions): InstalledLarkHost {
  const isEnabled = options.isEnabled ?? options.deps.isEnabled ?? larkConnectorOn
  const load = options.loadService ?? (() => import('./lark-host-service'))
  let stopped = false
  let instance: LarkHostService | null = null
  let activating: Promise<LarkHostService | null> | null = null

  const activate = (): Promise<LarkHostService | null> => {
    if (stopped || !isEnabled()) {
      return Promise.resolve(null)
    }
    if (instance) {
      return Promise.resolve(instance)
    }
    if (activating) {
      return activating
    }
    activating = load()
      .then(async ({ LarkHostService: ServiceCtor }) => {
        if (stopped || !isEnabled()) {
          return null
        }
        const created = new ServiceCtor({ ...options.deps, isEnabled })
        instance = created
        options.onInstance(created)
        try {
          await created.start()
        } catch (error) {
          if (instance === created) {
            instance = null
            options.onInstance(null)
          }
          created.stop()
          throw error
        }
        return created
      })
      .catch((error: unknown) => {
        console.warn('[lark] failed to initialize host service', error)
        return null
      })
      .finally(() => {
        activating = null
      })
    return activating
  }

  const hasConfiguredApps = (): boolean =>
    options.deps.getBots().some((bot) => (bot.larkApps?.length ?? 0) > 0)

  const unwatch = onLarkConnectorSwitched((on) => {
    if (on && hasConfiguredApps()) {
      void activate()
    } else if (!on && instance) {
      const current = instance
      instance = null
      options.onInstance(null)
      current.stop()
    }
  })

  if (isEnabled() && hasConfiguredApps()) {
    void activate()
  }

  return {
    ensureStarted: activate,
    stop: () => {
      stopped = true
      unwatch()
      if (instance) {
        const current = instance
        instance = null
        options.onInstance(null)
        current.stop()
      }
    }
  }
}
