// Lazy host installer for Feishu/Lark: loads zero service/WS modules and opens zero files until a Lark app is configured or setup starts.
import { credentialFileExists } from '../credentials/credential-file-io'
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

export type InstalledLarkHost = {
  stop: () => void
  ensureStarted: (options?: { ifConfigured?: boolean }) => Promise<LarkHostService | null>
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
        return instance === created ? created : null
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

  const hasConfiguredApps = async (): Promise<boolean> =>
    options.deps.getBots().some((b) => (b.larkApps?.length ?? 0) > 0) ||
    credentialFileExists(
      options.deps.credentialStore?.path ??
        defaultLarkCredentialStorePath(options.deps.userDataPath)
    )
  const ensureStarted = async (opts?: {
    ifConfigured?: boolean
  }): Promise<LarkHostService | null> => {
    if (stopped || !isEnabled()) {
      return null
    }
    if (instance) {
      return instance
    }
    if (opts?.ifConfigured && !(await hasConfiguredApps())) {
      return null
    }
    return activate()
  }
  const stopInstance = (): void => {
    const current = instance
    instance = null
    if (current) {
      options.onInstance(null)
      current.stop()
    }
  }
  // The off switch: sockets close when it flips off and come back when it flips on.
  const unwatch = onLarkConnectorSwitched((on) => {
    if (!on) {
      stopInstance()
    } else {
      void ensureStarted({ ifConfigured: true })
    }
  })

  if (isEnabled()) {
    void ensureStarted({ ifConfigured: true })
  }

  return {
    ensureStarted,
    stop: () => {
      stopped = true
      unwatch()
      stopInstance()
    }
  }
}
