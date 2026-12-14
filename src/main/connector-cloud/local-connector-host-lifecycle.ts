// Shared lazy lifecycle for local connector hosts (Feishu/Lark and Telegram).
// Keeps zero service/SDK modules loaded and zero files created until configured or setup starts,
// surfaces startup/decrypt failures explicitly, and recovers via atomic credential overwrite.
import { chmod, mkdir, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED,
  type LocalConnectorHostFailureReason
} from '../../shared/connectors/local-connector-host-contract'
import type { IntegrationCredentialService } from '../../shared/secure-storage/integration-credential-errors'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  CredentialDecryptionError,
  restrictCredentialFileToOwner,
  writeEncryptedCredential
} from '../credentials/integration-credential-file'

export type LocalConnectorHostService = { start: () => Promise<void>; stop: () => void }

/** Drops a deleted bot's accounts, starting a lazily-installed host only when it has records. */
export function forgetLocalConnectorBot<T extends { forgetBot(botId: string): Promise<void> }>(
  service: T | null,
  lifecycle: { startIfConfigured: () => Promise<T | null> } | null,
  botId: string
): void {
  const work = service
    ? service.forgetBot(botId)
    : lifecycle?.startIfConfigured().then((host) => host?.forgetBot(botId) ?? undefined)
  void work?.catch(() => undefined)
}
export type LocalConnectorHostResult<TService> =
  | { status: 'ready'; host: TService }
  | { status: 'idle' }
  | { status: 'off' }
  | { status: 'failed'; reason: LocalConnectorHostFailureReason }

export type LocalConnectorHostHandle<TService> = {
  ensureStarted: (options?: {
    ifConfigured?: boolean
  }) => Promise<LocalConnectorHostResult<TService>>
  startIfConfigured: () => Promise<TService | null>
  recoverWith: (overwrite: () => Promise<unknown>) => Promise<LocalConnectorHostResult<TService>>
  credentialFilePath: () => string
  endpointOverride?: string
}

export type InstalledLocalConnectorHost<TService> = LocalConnectorHostHandle<TService> & {
  stop: () => void
}

export type InstallLocalConnectorHostOptions<TService extends LocalConnectorHostService> = {
  tag: string
  isEnabled: () => boolean
  hasConfiguredRecords: () => boolean
  credentialFilePath: () => string
  endpointOverride?: string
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

/** Atomically replaces an unreadable credential store only when the secret store can seal. */
export async function writeSealedConnectorCredentials(
  service: IntegrationCredentialService,
  filePath: string,
  payload: string
): Promise<void> {
  if (!getSecretStore().isEncryptionAvailable('electron-sync')) {
    throw new CredentialDecryptionError(service)
  }
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700).catch(() => undefined)
  await writeEncryptedCredential(service, filePath, payload)
  await restrictCredentialFileToOwner(filePath)
}

type FileInspection = { kind: 'present'; sig: string } | { kind: 'absent' } | { kind: 'error' }

async function inspectCredentialFile(getPath: () => string): Promise<FileInspection> {
  let filePath: string
  try {
    filePath = getPath()
  } catch {
    return { kind: 'absent' }
  }
  try {
    const info = await stat(filePath)
    return { kind: 'present', sig: `${info.mtimeMs}:${info.size}` }
  } catch (error: unknown) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : ''
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'absent' } : { kind: 'error' }
  }
}

export function installLocalConnectorHost<TService extends LocalConnectorHostService>(
  options: InstallLocalConnectorHostOptions<TService>
): InstalledLocalConnectorHost<TService> {
  let stopped = false
  let generation = 0
  let instance: TService | null = null
  let starting: TService | null = null
  let activating: Promise<LocalConnectorHostResult<TService>> | null = null
  let recovering: Promise<LocalConnectorHostResult<TService>> | null = null
  let lastFailure: { reason: LocalConnectorHostFailureReason; sig: string | null } | null = null
  let hadFailure = false
  const isOff = (): boolean => stopped || !options.isEnabled()
  const quickResult = (): LocalConnectorHostResult<TService> | null =>
    isOff() ? { status: 'off' } : instance ? { status: 'ready', host: instance } : null

  const fail = (
    reason: LocalConnectorHostFailureReason,
    sig: string | null
  ): LocalConnectorHostResult<TService> => {
    lastFailure = { reason, sig }
    hadFailure = true
    return { status: 'failed', reason }
  }

  const stopInstance = (): void => {
    generation += 1
    activating = null
    const inFlight = starting
    starting = null
    inFlight?.stop()
    const current = instance
    instance = null
    if (current) {
      options.onInstance(null)
      current.stop()
    }
  }

  const activate = (): Promise<LocalConnectorHostResult<TService>> => {
    const quick = quickResult()
    if (quick) {
      return Promise.resolve(quick)
    }
    if (activating) {
      return activating
    }
    const gen = generation
    let created: TService | undefined
    const pending = inspectCredentialFile(options.credentialFilePath)
      .then(async (before): Promise<LocalConnectorHostResult<TService>> => {
        if (isOff() || gen !== generation) {
          return isOff() ? { status: 'off' } : activate()
        }
        if (before.kind === 'error') {
          return fail(LOCAL_CONNECTOR_HOST_START_FAILED, null)
        }
        const sigBefore = before.kind === 'present' ? before.sig : null
        try {
          created = await options.createService()
          if (isOff() || gen !== generation) {
            created.stop()
            return isOff() ? { status: 'off' } : await activate()
          }
          starting = created
          await created.start()
          if (isOff() || gen !== generation || starting !== created) {
            created.stop()
            return isOff() ? { status: 'off' } : await activate()
          }
          const notifyRecovery = hadFailure
          lastFailure = null
          hadFailure = false
          instance = created
          options.onInstance(created)
          if (notifyRecovery) {
            options.onStateChanged?.()
          }
          return { status: 'ready', host: created }
        } catch (error: unknown) {
          console.warn(`[${options.tag}] failed to initialize host service`, error)
          created?.stop()
          if (isOff() || gen !== generation) {
            return isOff() ? { status: 'off' } : await activate()
          }
          const reason = classifyLocalConnectorHostError(error)
          const after =
            reason === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE && sigBefore !== null
              ? await inspectCredentialFile(options.credentialFilePath)
              : null
          if (isOff() || gen !== generation) {
            return isOff() ? { status: 'off' } : await activate()
          }
          const sig = after?.kind === 'present' && after.sig === sigBefore ? sigBefore : null
          return fail(reason, sig)
        } finally {
          if (created && starting === created) {
            starting = null
          }
        }
      })
      .finally(() => {
        if (activating === pending) {
          activating = null
        }
      })
    activating = pending
    return pending
  }

  const ensureStarted = async (opts?: {
    ifConfigured?: boolean
  }): Promise<LocalConnectorHostResult<TService>> => {
    const quick = quickResult()
    if (quick) {
      return quick
    }
    if (recovering || activating) {
      return (recovering ?? activating)!
    }
    const gen = generation
    const inspected = await inspectCredentialFile(options.credentialFilePath)
    if (isOff() || gen !== generation) {
      return isOff() ? { status: 'off' } : ensureStarted(opts)
    }
    if (inspected.kind === 'error') {
      return fail(LOCAL_CONNECTOR_HOST_START_FAILED, null)
    }
    if (lastFailure) {
      if (lastFailure.reason === LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE) {
        if (
          lastFailure.sig !== null &&
          inspected.kind === 'present' &&
          inspected.sig === lastFailure.sig
        ) {
          return { status: 'failed', reason: LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE }
        }
        lastFailure = null
      } else if (opts?.ifConfigured) {
        return { status: 'failed', reason: lastFailure.reason }
      } else {
        lastFailure = null
      }
    }
    if (opts?.ifConfigured && !options.hasConfiguredRecords() && inspected.kind === 'absent') {
      return { status: 'idle' }
    }
    return activate()
  }

  const recoverWith = (
    overwrite: () => Promise<unknown>
  ): Promise<LocalConnectorHostResult<TService>> => {
    const quick = quickResult()
    if (quick) {
      return Promise.resolve(quick)
    }
    const run = async (): Promise<LocalConnectorHostResult<TService>> => {
      if (activating) {
        const settled = await activating
        if (settled.status === 'ready' || settled.status === 'off') {
          return settled
        }
      }
      const afterWait = quickResult()
      if (afterWait) {
        return afterWait
      }
      try {
        await overwrite()
      } catch (error: unknown) {
        console.warn(`[${options.tag}] failed to replace unreadable credentials`, error)
        return { status: 'failed', reason: classifyLocalConnectorHostError(error) }
      }
      lastFailure = null
      return activate()
    }
    const pending = (recovering ? recovering.then(run, run) : run()).finally(() => {
      if (recovering === pending) {
        recovering = null
      }
    })
    recovering = pending
    return pending
  }

  const unwatch = options.watchEnabled?.((on) => {
    if (!on) {
      lastFailure = null
      hadFailure = false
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
    startIfConfigured: () =>
      ensureStarted({ ifConfigured: true }).then((r) => (r.status === 'ready' ? r.host : null)),
    recoverWith,
    credentialFilePath: options.credentialFilePath,
    ...(options.endpointOverride ? { endpointOverride: options.endpointOverride } : {}),
    stop: () => {
      stopped = true
      lastFailure = null
      hadFailure = false
      unwatch?.()
      stopInstance()
    }
  }
}
