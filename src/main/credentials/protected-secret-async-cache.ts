import { isDesktopCoreOwnerBackend } from '#shared/backend/desktop-core-owner-switch'
import { getSecretStore } from '#shared/secure-storage/secret-store'

/** One protected value the next save will write. */
export type ProtectedSecretPlaintext = { slot: string; plaintext: string }

/** One protected value a profile load or migration will unseal. */
export type ProtectedSecretCiphertext = { slot: string; ciphertext: string }

type SealRequest = { plaintext: string; settled: Promise<void> }
type UnsealRequest = { ciphertext: string; settled: Promise<void> }
type FailedUnseal = { ciphertext: string; status: 'failed' | 'unavailable' }

const DEFAULT_ASYNC_SECRET_CONCURRENCY = 8

/**
 * Bounded async seal/unseal prefetch cache for ProtectedSecretPersistence.
 * A slot's in-flight request only publishes if it has not been superseded or cleared.
 */
export class ProtectedSecretAsyncCache {
  private readonly readySeals = new Map<string, { plaintext: string; blob: string }>()
  private readonly sealRequests = new Map<string, SealRequest>()
  private readonly failedSeals = new Map<string, string>()
  private readonly readyUnseals = new Map<string, { ciphertext: string; plaintext: string }>()
  private readonly unsealRequests = new Map<string, UnsealRequest>()
  private readonly failedUnseals = new Map<string, FailedUnseal>()

  clearSlot(slot: string): void {
    this.readySeals.delete(slot)
    this.sealRequests.delete(slot)
    this.failedSeals.delete(slot)
    this.readyUnseals.delete(slot)
    this.unsealRequests.delete(slot)
    this.failedUnseals.delete(slot)
  }

  forgetFailedSeals(): void {
    this.failedSeals.clear()
  }

  takeFailedSeal(slot: string, plaintext: string): boolean {
    if (this.failedSeals.get(slot) !== plaintext) {
      return false
    }
    this.failedSeals.delete(slot)
    return true
  }

  readySealFor(slot: string, plaintext: string): string | null {
    const ready = this.readySeals.get(slot)
    return ready?.plaintext === plaintext ? ready.blob : null
  }

  takeReadyUnseal(slot: string, ciphertext: string): string | null {
    const ready = this.readyUnseals.get(slot)
    if (ready?.ciphertext !== ciphertext) {
      return null
    }
    this.readyUnseals.delete(slot)
    return ready.plaintext
  }

  takeFailedUnseal(slot: string, ciphertext: string): 'failed' | 'unavailable' | null {
    const failed = this.failedUnseals.get(slot)
    if (failed?.ciphertext !== ciphertext) {
      return null
    }
    this.failedUnseals.delete(slot)
    return failed.status
  }

  sealAhead(
    values: readonly ProtectedSecretPlaintext[],
    canSeal: (slot: string, plaintext: string) => boolean,
    concurrency = DEFAULT_ASYNC_SECRET_CONCURRENCY
  ): Promise<void> | null {
    const pending: Promise<void>[] = []
    const work: (() => Promise<void>)[] = []
    for (const { slot, plaintext } of values) {
      if (
        plaintext === '' ||
        this.failedSeals.get(slot) === plaintext ||
        this.readySeals.get(slot)?.plaintext === plaintext ||
        !canSeal(slot, plaintext)
      ) {
        continue
      }
      const current = this.sealRequests.get(slot)
      if (current?.plaintext === plaintext) {
        pending.push(current.settled)
        continue
      }
      let resolveSettled!: () => void
      const request: SealRequest = {
        plaintext,
        settled: new Promise<void>((resolve) => {
          resolveSettled = resolve
        })
      }
      this.sealRequests.set(slot, request)
      pending.push(request.settled)
      work.push(async () => {
        try {
          if (this.sealRequests.get(slot) !== request) {
            return
          }
          const blob = await sealString(plaintext)
          if (this.sealRequests.get(slot) === request) {
            this.sealRequests.delete(slot)
            this.readySeals.set(slot, { plaintext, blob })
          }
        } catch {
          if (this.sealRequests.get(slot) === request) {
            this.sealRequests.delete(slot)
            this.failedSeals.set(slot, plaintext)
          }
        } finally {
          resolveSettled()
        }
      })
    }
    if (work.length > 0) {
      void runBoundedConcurrency(work, concurrency)
    }
    return pending.length > 0 ? Promise.all(pending).then(() => {}) : null
  }

  unsealAhead(
    values: readonly ProtectedSecretCiphertext[],
    concurrency = DEFAULT_ASYNC_SECRET_CONCURRENCY
  ): Promise<void> | null {
    const pending: Promise<void>[] = []
    const work: (() => Promise<void>)[] = []
    for (const { slot, ciphertext } of values) {
      if (
        ciphertext === '' ||
        this.failedUnseals.get(slot)?.ciphertext === ciphertext ||
        this.readyUnseals.get(slot)?.ciphertext === ciphertext
      ) {
        continue
      }
      const current = this.unsealRequests.get(slot)
      if (current?.ciphertext === ciphertext) {
        pending.push(current.settled)
        continue
      }
      let resolveSettled!: () => void
      const request: UnsealRequest = {
        ciphertext,
        settled: new Promise<void>((resolve) => {
          resolveSettled = resolve
        })
      }
      this.unsealRequests.set(slot, request)
      pending.push(request.settled)
      work.push(async () => {
        try {
          if (this.unsealRequests.get(slot) !== request) {
            return
          }
          const plaintext = await unsealString(ciphertext)
          if (this.unsealRequests.get(slot) === request) {
            this.unsealRequests.delete(slot)
            this.readyUnseals.set(slot, { ciphertext, plaintext })
          }
        } catch (error) {
          if (this.unsealRequests.get(slot) === request) {
            this.unsealRequests.delete(slot)
            this.failedUnseals.set(slot, {
              ciphertext,
              status: isSecretUnavailableError(error) ? 'unavailable' : 'failed'
            })
          }
        } finally {
          resolveSettled()
        }
      })
    }
    if (work.length > 0) {
      void runBoundedConcurrency(work, concurrency)
    }
    return pending.length > 0 ? Promise.all(pending).then(() => {}) : null
  }
}

async function sealString(plaintext: string): Promise<string> {
  const store = getSecretStore()
  const sealed = store.encryptStringAsync
    ? await store.encryptStringAsync(plaintext)
    : store.encryptString(plaintext)
  return sealed.toString('base64')
}

async function unsealString(ciphertext: string): Promise<string> {
  const store = getSecretStore()
  const cipher = Buffer.from(ciphertext, 'base64')
  return store.decryptStringAsync
    ? await store.decryptStringAsync(cipher)
    : store.decryptString(cipher)
}

export function isSecretUnavailableError(error: unknown): boolean {
  const seen = new Set<Error>()
  let current: unknown = error
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    if (
      current.name === 'AbortError' ||
      current.message.startsWith('secrets_unavailable:') ||
      current.message.includes('Orca disconnected') ||
      current.message.startsWith('Too many ')
    ) {
      return true
    }
    current = isDesktopCoreOwnerBackend() ? current.cause : undefined
  }
  return false
}

export function secretUnavailableError(message: string): Error {
  return new Error(`${message} because the key store is unavailable`, {
    cause: new Error('secrets_unavailable: encryption is unavailable')
  })
}

async function runBoundedConcurrency(
  tasks: readonly (() => Promise<void>)[],
  concurrency: number
): Promise<void> {
  const limit = Math.max(1, Math.min(concurrency, tasks.length))
  let nextIndex = 0
  const workers = Array.from({ length: limit }, async () => {
    while (nextIndex < tasks.length) {
      const task = tasks[nextIndex++]
      await task()
    }
  })
  await Promise.all(workers)
}
