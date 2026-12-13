// Shared lazy lifecycle for local connector hosts (Feishu/Lark and Telegram).
// Keeps zero service/SDK modules loaded and zero files created until configured or setup starts,
// and surfaces startup/decrypt failures explicitly instead of collapsing them to off or empty.
import { stat } from 'node:fs/promises'
import {
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED,
  type LocalConnectorHostFailureReason
} from '../../shared/connectors/local-connector-host-contract'
import { CredentialDecryptionError } from '../credentials/integration-credential-file'

export type LocalConnectorHostService = { start: () => Promise<void>; stop: () => void }
export type LocalConnectorRpcResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type LocalConnectorHostResult<TService> =
  | { status: 'ready'; host: TService }
  | { status: 'idle' }
  | { status: 'off' }
  | { status: 'failed'; reason: LocalConnectorHostFailureReason }

export type LocalConnectorHostRecoveryResult<TService, T> =
  | { status: 'off' }
  | { status: 'failed'; reason: LocalConnectorHostFailureReason }
  | { status: 'unchanged'; value: T }
  | { status: 'recovered'; host: TService; value: T }

export type LocalConnectorHostHandle<TService> = {
  ensureStarted: (options?: {
    ifConfigured?: boolean
  }) => Promise<LocalConnectorHostResult<TService>>
  recover: <T>(
    run: (candidate: TService) => Promise<{ recovered: boolean; value: T }>
  ) => Promise<LocalConnectorHostRecoveryResult<TService, T>>
}

export type InstalledLocalConnectorHost<TService> = LocalConnectorHostHandle<TService> & {
  stop: () => void
}

export type InstallLocalConnectorHostOptions<TService extends LocalConnectorHostService> = {
  tag: string
  isEnabled: () => boolean
  hasConfiguredRecords: () => boolean
  credentialFilePath: () => string
  createService: () => Promise<TService>
  onInstance: (service: TService | null) => void
  onStateChanged?: () => void
  watchEnabled?: (listener: (enabled: boolean) => void) => () => void
}

export function classifyLocalConnectorHostError(error: unknown): LocalConnectorHostFailureReason {
  return error instanceof CredentialDecryptionError ||
    (error instanceof Error && error.name === 'CredentialDecryptionError')
    ? LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
    : LOCAL_CONNECTOR_HOST_START_FAILED
}

async function credentialFileSignature(getPath: () => string): Promise<string | null> {
  try {
    const info = await stat(getPath())
    return `${info.mtimeMs}:${info.size}`
  } catch {
    return null
  }
}

export function installLocalConnectorHost<TService extends LocalConnectorHostService>(
  options: InstallLocalConnectorHostOptions<TService>
): InstalledLocalConnectorHost<TService> {
  let stopped = false
  let instance: TService | null = null
  let activating: Promise<LocalConnectorHostResult<TService>> | null = null
  let unreadableSignature: string | null = null

  const stopInstance = (): void => {
    const current = instance
    instance = null
    if (current) {
      options.onInstance(null)
      current.stop()
    }
  }

  const activate = (): Promise<LocalConnectorHostResult<TService>> => {
    if (stopped || !options.isEnabled()) {
      return Promise.resolve({ status: 'off' })
    }
    if (instance) {
      return Promise.resolve({ status: 'ready', host: instance })
    }
    if (activating) {
      return activating
    }
    let created: TService | undefined
    activating = options
      .createService()
      .then(async (service): Promise<LocalConnectorHostResult<TService>> => {
        created = service
        if (stopped || !options.isEnabled()) {
          created.stop()
          return { status: 'off' }
        }
        await created.start()
        if (stopped || !options.isEnabled()) {
          created.stop()
          return { status: 'off' }
        }
        unreadableSignature = null
        instance = created
        options.onInstance(created)
        return { status: 'ready', host: created }
      })
      .catch(async (error: unknown): Promise<LocalConnectorHostResult<TService>> => {
        console.warn(`[${options.tag}] failed to initialize host service`, error)
        if (created) {
          if (instance === created) {
            instance = null
            options.onInstance(null)
          }
          created.stop()
        }
        if (stopped || !options.isEnabled()) {
          return { status: 'off' }
        }
        const reason = classifyLocalConnectorHostError(error)
        unreadableSignature =
          reason === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE
            ? await credentialFileSignature(options.credentialFilePath)
            : null
        options.onStateChanged?.()
        return { status: 'failed', reason }
      })
      .finally(() => {
        activating = null
      })
    return activating
  }

  const ensureStarted = async (opts?: {
    ifConfigured?: boolean
  }): Promise<LocalConnectorHostResult<TService>> => {
    if (stopped || !options.isEnabled()) {
      return { status: 'off' }
    }
    if (instance) {
      return { status: 'ready', host: instance }
    }
    if (activating) {
      return activating
    }
    const sig = await credentialFileSignature(options.credentialFilePath)
    if (unreadableSignature !== null) {
      if (sig !== null && sig === unreadableSignature) {
        return { status: 'failed', reason: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
      }
      unreadableSignature = null
    }
    if (opts?.ifConfigured && !options.hasConfiguredRecords() && sig === null) {
      return { status: 'idle' }
    }
    return activate()
  }

  const recover = async <T>(
    run: (candidate: TService) => Promise<{ recovered: boolean; value: T }>
  ): Promise<LocalConnectorHostRecoveryResult<TService, T>> => {
    if (stopped || !options.isEnabled()) {
      return { status: 'off' }
    }
    const existing = instance
      ? ({ status: 'ready', host: instance } as const)
      : activating
        ? await activating
        : null
    if (existing?.status === 'ready') {
      const { recovered, value } = await run(existing.host)
      return recovered
        ? { status: 'recovered', host: existing.host, value }
        : { status: 'unchanged', value }
    }
    if (existing?.status === 'off') {
      return { status: 'off' }
    }
    let candidate: TService | undefined
    try {
      candidate = await options.createService()
      if (stopped || !options.isEnabled()) {
        candidate.stop()
        return { status: 'off' }
      }
      const { recovered, value } = await run(candidate)
      candidate.stop()
      candidate = undefined
      if (!recovered) {
        return { status: 'unchanged', value }
      }
      unreadableSignature = null
      const started = await activate()
      if (started.status === 'ready') {
        options.onStateChanged?.()
        return { status: 'recovered', host: started.host, value }
      }
      return started.status === 'failed'
        ? { status: 'failed', reason: started.reason }
        : { status: 'off' }
    } catch (error: unknown) {
      candidate?.stop()
      console.warn(`[${options.tag}] failed to recover host service`, error)
      return { status: 'failed', reason: classifyLocalConnectorHostError(error) }
    }
  }

  const unwatch = options.watchEnabled?.((on) => {
    if (!on) {
      unreadableSignature = null
      stopInstance()
    } else {
      void ensureStarted({ ifConfigured: true })
    }
  })

  if (options.isEnabled()) {
    void ensureStarted({ ifConfigured: true })
  }

  return {
    ensureStarted,
    recover,
    stop: () => {
      stopped = true
      unreadableSignature = null
      unwatch?.()
      stopInstance()
    }
  }
}
