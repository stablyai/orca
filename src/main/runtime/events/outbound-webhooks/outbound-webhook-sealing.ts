import { OutboundWebhookError } from '#shared/outbound-webhooks/outbound-webhook-types'
import {
  getSecretStore,
  hasSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import {
  isElectronSyncEncryptionAvailable,
  sealElectronSyncSecret,
  unsealElectronSyncSecret
} from '../../../credentials/electron-sync-secret-sealing'

export type StoredField = { kind: 'sealed'; value: string } | { kind: 'plaintext'; value: string }

export type WebhookSealingOptions = {
  allowPlaintext?: boolean
  secretStore?: SecretStore
}

function plaintextAllowed(options: WebhookSealingOptions): boolean {
  // Explicit boolean option overrides environment variable so `allowPlaintext: false` always stays strict.
  return options.allowPlaintext ?? process.env.ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT === '1'
}

function resolveSecretStore(options: WebhookSealingOptions): SecretStore | null {
  if (options.secretStore) {
    return options.secretStore
  }
  return hasSecretStore() ? getSecretStore() : null
}

type SealingAvailability = 'available' | 'unsupported' | 'error'

async function probeSealingAvailability(store: SecretStore): Promise<SealingAvailability> {
  if (store.encryptStringAsync) {
    if (isElectronSyncEncryptionAvailable(store)) {
      return 'available'
    }
    if (!store.refreshStatus) {
      return 'error'
    }
    try {
      const live = await store.refreshStatus()
      return live.electronSyncAvailable ? 'available' : 'unsupported'
    } catch {
      return 'error'
    }
  }
  return store.isEncryptionAvailable() ? 'available' : 'unsupported'
}

export async function sealWebhookFieldAsync(
  plain: string,
  options: WebhookSealingOptions
): Promise<StoredField> {
  const store = resolveSecretStore(options)
  if (store) {
    const availability = await probeSealingAvailability(store)
    if (availability === 'available') {
      // Propagate sealing failures instead of silently downgrading to plaintext.
      const cipher = await sealElectronSyncSecret(plain, store)
      return { kind: 'sealed', value: cipher.toString('base64') }
    }
    if (availability === 'error') {
      throw new OutboundWebhookError(
        'secret_storage_unavailable',
        'Could not verify host secret sealing availability; refusing plaintext fallback'
      )
    }
  }
  if (plaintextAllowed(options)) {
    return { kind: 'plaintext', value: plain }
  }
  throw new OutboundWebhookError(
    'secret_storage_unavailable',
    'Host secret sealing is unavailable; configure Orca host secret storage or opt in explicitly with ORCA_OUTBOUND_WEBHOOK_ALLOW_PLAINTEXT=1'
  )
}

export async function unsealWebhookFieldAsync(
  field: StoredField,
  options: WebhookSealingOptions
): Promise<string | null> {
  if (field.kind === 'plaintext') {
    return plaintextAllowed(options) ? field.value : null
  }
  const store = resolveSecretStore(options)
  if (!store || (await probeSealingAvailability(store)) !== 'available') {
    return null
  }
  try {
    return await unsealElectronSyncSecret(Buffer.from(field.value, 'base64'), store)
  } catch {
    return null
  }
}

/** Coordinates active-only waiters across load, unseal and auth awaits so stop/dispose wakes them without interrupting shared work. */
export class SubscriptionUnsealWaiters {
  private readonly waitersById = new Map<string, Set<() => void>>()
  private readonly disposeWaiters = new Set<() => void>()
  private disposed = false

  /** Resolves `true` once `work` settles, or `false` immediately if disposed (without cancelling shared work). */
  waitUntilDisposed(work: Promise<unknown>): Promise<boolean> {
    if (this.disposed) {
      void work.catch(() => undefined)
      return Promise.resolve(false)
    }
    return new Promise<boolean>((resolve, reject) => {
      let done = false
      const settle = (completed: boolean): void => {
        if (done) {
          return
        }
        done = true
        this.disposeWaiters.delete(onDispose)
        resolve(completed)
      }
      const onDispose = (): void => settle(false)
      this.disposeWaiters.add(onDispose)
      work.then(
        () => settle(true),
        (error) => {
          if (done) {
            return
          }
          done = true
          this.disposeWaiters.delete(onDispose)
          reject(error)
        }
      )
    })
  }

  wait(id: string, work: Promise<void>): Promise<void> {
    return this.waitWhileAnyActive([id], work).then(() => undefined)
  }

  /** Resolves with `work`'s result, or `null` immediately once every watched subscription ID stops or the service disposes. */
  waitWhileAnyActive<T>(ids: readonly string[], work: Promise<T>): Promise<T | null> {
    const remaining = new Set(ids)
    if (this.disposed || remaining.size === 0) {
      void work.catch(() => undefined)
      return Promise.resolve(null)
    }
    return new Promise<T | null>((resolve, reject) => {
      let done = false
      const perId = new Map<string, () => void>()
      const cleanup = (): void => {
        this.disposeWaiters.delete(onDispose)
        for (const [id, wake] of perId) {
          const waiters = this.waitersById.get(id)
          waiters?.delete(wake)
          if (waiters && waiters.size === 0) {
            this.waitersById.delete(id)
          }
        }
        perId.clear()
      }
      const settle = (value: T | null): void => {
        if (done) {
          return
        }
        done = true
        cleanup()
        resolve(value)
      }
      const onDispose = (): void => settle(null)
      this.disposeWaiters.add(onDispose)
      for (const id of remaining) {
        const onStop = (): void => {
          remaining.delete(id)
          perId.delete(id)
          if (remaining.size === 0) {
            settle(null)
          }
        }
        perId.set(id, onStop)
        let waiters = this.waitersById.get(id)
        if (!waiters) {
          waiters = new Set()
          this.waitersById.set(id, waiters)
        }
        waiters.add(onStop)
      }
      work.then(
        (value) => settle(value),
        (error) => {
          if (done) {
            return
          }
          done = true
          cleanup()
          reject(error)
        }
      )
    })
  }

  wake(id: string): void {
    const waiters = this.waitersById.get(id)
    if (!waiters) {
      return
    }
    this.waitersById.delete(id)
    for (const wake of waiters) {
      wake()
    }
  }

  dispose(): void {
    this.disposed = true
    const onDispose = [...this.disposeWaiters]
    this.disposeWaiters.clear()
    for (const wake of onDispose) {
      wake()
    }
    for (const waiters of this.waitersById.values()) {
      for (const wake of waiters) {
        wake()
      }
    }
    this.waitersById.clear()
  }
}
