import type { PersistedQuery } from '@tanstack/query-persist-client-core'
import { orcaQueryStoreKey, type OrcaQueryStoreBackend } from './query-storage'
import { DEVICE_STORE_MAX_VALUE_LENGTH, encodeDeviceStoreValue } from './device-store-value-codec'

const RETRIES_MS = [2_000, 8_000, 30_000]

type RecordOperation = {
  generation: number
  identity: string
  value: string | null
  attempt: number
  timer?: ReturnType<typeof setTimeout>
}

type KeyState = {
  generation: number
  confirmed: string | undefined
  exhausted?: string
  pending?: RecordOperation
}

/** Owns only families that distinguish historical writes from ordinary query successes. */
export class FencedQueryRecords {
  private readonly records = new Map<string, KeyState>()
  private flushing: Promise<void> = Promise.resolve()
  private stopped = false

  constructor(private readonly backend: OrcaQueryStoreBackend) {}

  generation(key: string): number {
    return this.records.get(key)?.generation ?? 0
  }

  isCurrent(key: string, generation: number): boolean {
    return !this.stopped && this.generation(key) === generation
  }

  change(
    key: string,
    identity: string,
    record: (() => PersistedQuery) | null,
    restoreGeneration?: number
  ): void {
    if (
      this.stopped ||
      (restoreGeneration !== undefined && restoreGeneration !== this.generation(key))
    ) {
      return
    }
    const state: KeyState = this.records.get(key) ?? { generation: 0, confirmed: undefined }
    this.records.set(key, state)
    if (
      state.pending?.identity === identity ||
      (!state.pending && (state.confirmed === identity || state.exhausted === identity))
    ) {
      return
    }
    clearTimeout(state.pending?.timer)
    state.exhausted = undefined
    const generation = ++state.generation
    let value: string | null = null
    if (record) {
      try {
        const encoded = encodeDeviceStoreValue(record())
        if (encoded.length <= DEVICE_STORE_MAX_VALUE_LENGTH) {
          value = encoded
        }
      } catch {
        // Unencodable records retire the earlier copy.
      }
    }
    if (state.generation !== generation) {
      return
    }
    const operation = { generation, identity, value, attempt: 0 }
    state.pending = operation
    this.enqueue(key, state, operation)
  }

  flush(): Promise<void> {
    return this.flushing
  }

  stop(): void {
    this.stopped = true
    for (const state of this.records.values()) {
      clearTimeout(state.pending?.timer)
    }
  }

  private enqueue(key: string, state: KeyState, operation: RecordOperation): void {
    this.flushing = this.flushing.then(async () => {
      if (state.pending !== operation || state.generation !== operation.generation) {
        return
      }
      let written = false
      try {
        written = (
          await this.backend.write([{ key: orcaQueryStoreKey(key), value: operation.value }])
        ).written
      } catch {
        // The current desired state owns the retry.
      }
      if (state.pending !== operation || state.generation !== operation.generation) {
        return
      }
      if (written) {
        state.confirmed = operation.identity
        state.pending = undefined
        return
      }
      state.confirmed = undefined
      const delay = RETRIES_MS[operation.attempt++]
      if (delay === undefined || this.stopped) {
        state.pending = undefined
        state.exhausted = operation.identity
        return
      }
      operation.timer = setTimeout(() => this.enqueue(key, state, operation), delay)
    })
  }
}
