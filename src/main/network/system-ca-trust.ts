import https from 'node:https'
import tls from 'node:tls'

type TlsCaStore = {
  getCACertificates?: (type?: 'default' | 'system' | 'bundled' | 'extra') => string[]
  setDefaultCACertificates?: (certs: readonly (string | NodeJS.ArrayBufferView)[]) => void
}

export type SystemCaTrustControllerDeps = {
  tlsStore?: TlsCaStore
  env?: NodeJS.ProcessEnv
  destroyHttpsAgent?: () => void
  warn?: (message: string, error?: unknown) => void
}

export type SystemCaTrustApplyResult = {
  active: boolean
  source: 'setting' | 'env' | 'none' | 'unsupported' | 'error'
  systemCertificateCount: number
}

export type SystemCaTrustController = {
  apply: (enabled: boolean) => SystemCaTrustApplyResult
  isActive: () => boolean
}

function isEnvSystemCaEnabled(value: string | undefined): boolean {
  return value === '1'
}

export function createSystemCaTrustController(
  deps: SystemCaTrustControllerDeps = {}
): SystemCaTrustController {
  const tlsStore: TlsCaStore = deps.tlsStore ?? tls
  const env = deps.env ?? process.env
  const destroyHttpsAgent = deps.destroyHttpsAgent ?? (() => https.globalAgent.destroy())
  const warn = deps.warn ?? ((message: string, error?: unknown) => console.warn(message, error))

  // Captured before any setting mutation so an inherited NODE_USE_SYSTEM_CA=1 is always honored.
  const inheritedEnvValue = env.NODE_USE_SYSTEM_CA
  const inheritedFromEnv = isEnvSystemCaEnabled(inheritedEnvValue)

  let baselineDefaultCerts: readonly string[] | null = null
  let appliedBySetting = false
  let adoptedFromEnv = false
  let appliedSystemCertCount = 0
  let loggedUnsupported = false

  const mergeSystemCertificates = (source: 'setting' | 'env'): SystemCaTrustApplyResult => {
    if (
      typeof tlsStore.getCACertificates !== 'function' ||
      typeof tlsStore.setDefaultCACertificates !== 'function'
    ) {
      if (!loggedUnsupported) {
        loggedUnsupported = true
        warn('[tls] Runtime does not support loading system CA certificates')
      }
      return { active: false, source: 'unsupported', systemCertificateCount: 0 }
    }

    try {
      // Snapshot lazily so disabled startups pay zero cost; 'default' preserves bundled + NODE_EXTRA_CA_CERTS.
      baselineDefaultCerts ??= tlsStore.getCACertificates('default')
      const systemCerts = tlsStore.getCACertificates('system')
      const merged = Array.from(new Set([...baselineDefaultCerts, ...systemCerts]))
      tlsStore.setDefaultCACertificates(merged)
      if (source === 'setting') {
        // Propagate to newly spawned plugin workers and Node child processes.
        env.NODE_USE_SYSTEM_CA = '1'
        appliedBySetting = true
      } else {
        adoptedFromEnv = true
      }
      appliedSystemCertCount = systemCerts.length
      return {
        active: true,
        source,
        systemCertificateCount: systemCerts.length
      }
    } catch (error) {
      warn('[tls] Failed to load system root certificates:', error)
      return { active: false, source: 'error', systemCertificateCount: 0 }
    }
  }

  const apply = (enabled: boolean): SystemCaTrustApplyResult => {
    if (inheritedFromEnv) {
      return { active: true, source: 'env', systemCertificateCount: 0 }
    }

    // Login-shell env adoption (e.g., WSL orcad) can set NODE_USE_SYSTEM_CA=1 after Node booted.
    const envAdoptedAfterStartup = !appliedBySetting && isEnvSystemCaEnabled(env.NODE_USE_SYSTEM_CA)
    if (adoptedFromEnv || envAdoptedAfterStartup) {
      if (adoptedFromEnv) {
        return {
          active: true,
          source: 'env',
          systemCertificateCount: appliedSystemCertCount
        }
      }
      return mergeSystemCertificates('env')
    }

    if (!enabled) {
      if (!appliedBySetting) {
        // Zero startup cost when disabled: never read the OS trust store.
        return { active: false, source: 'none', systemCertificateCount: 0 }
      }
      if (baselineDefaultCerts && typeof tlsStore.setDefaultCACertificates === 'function') {
        try {
          tlsStore.setDefaultCACertificates(baselineDefaultCerts)
          destroyHttpsAgent()
        } catch (error) {
          warn('[tls] Failed to restore default CA certificates:', error)
        }
      }
      if (inheritedEnvValue === undefined) {
        delete env.NODE_USE_SYSTEM_CA
      } else {
        env.NODE_USE_SYSTEM_CA = inheritedEnvValue
      }
      appliedBySetting = false
      appliedSystemCertCount = 0
      return { active: false, source: 'none', systemCertificateCount: 0 }
    }

    if (appliedBySetting) {
      return {
        active: true,
        source: 'setting',
        systemCertificateCount: appliedSystemCertCount
      }
    }

    return mergeSystemCertificates('setting')
  }

  return {
    apply,
    isActive: () => inheritedFromEnv || adoptedFromEnv || appliedBySetting
  }
}

const defaultSystemCaTrustController = createSystemCaTrustController()

export function applySystemCaTrust(enabled: boolean): SystemCaTrustApplyResult {
  return defaultSystemCaTrustController.apply(enabled)
}

export function isSystemCaTrustActive(): boolean {
  return defaultSystemCaTrustController.isActive()
}
