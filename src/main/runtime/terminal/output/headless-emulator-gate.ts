import {
  getLoadedHeadlessEmulator,
  isHeadlessEmulatorLoading,
  loadHeadlessEmulator,
  type HeadlessEmulatorClass
} from '../../../daemon/emulation/headless-emulator-loader'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'
import type {
  HeadlessSeedMetadata,
  RuntimeHeadlessTerminal
} from '../records/runtime-terminal-state-records'

// Bound both retained strings and tiny operations across all mirrors waiting for the same chunk.
const MAX_BUFFERED_BYTES = 32 * 1024 * 1024
const MAX_BUFFERED_OPERATIONS = 8192

type Model = RuntimeHeadlessTerminal
type CreateModel = (Emulator: HeadlessEmulatorClass) => Model

/** A single PTY incarnation. Only emulator work waits; ownership and metadata change on arrival. */
export class PendingHeadlessTerminal {
  readonly ready = Promise.withResolvers<Model | null>()
  readonly operations: ((state: Model) => void)[] = []
  private readonly waiters: (() => void)[] = []
  bytes = 0
  onHeldReady?: (state: Model | null) => void

  constructor(
    readonly create: CreateModel,
    readonly ptyId: string,
    private readonly reserve: (bytes: number) => boolean
  ) {}

  defer(op: (state: Model) => void, bytes = 0): void {
    if (this.reserve(bytes)) {
      this.operations.push(op)
    }
  }

  cancelWaiters(): void {
    for (const cancel of this.waiters) {
      cancel()
    }
    this.waiters.length = 0
  }

  deferResult<T>(op: (state: Model) => Promise<T>, fallback: T): Promise<T> {
    if (!this.reserve(0)) {
      return Promise.resolve(fallback)
    }
    return new Promise<T>((resolve, reject) => {
      this.waiters.push(() => resolve(fallback))
      this.operations.push((state) => {
        try {
          op(state).then(resolve, reject)
        } catch (error) {
          reject(error)
        }
      })
    })
  }
}

export type HeadlessTerminalModel = Model | PendingHeadlessTerminal

export function onHeadlessReady(
  model: HeadlessTerminalModel | undefined,
  op: (state: Model) => void,
  bytes = 0
): void {
  if (model instanceof PendingHeadlessTerminal) {
    model.defer(op, bytes)
  } else if (model) {
    op(model)
  }
}

export function retainedChunkBytes(data: string, scan?: PreScannedHeadlessTerminalChunk): number {
  return (
    2 *
    (data.length +
      (scan?.escapeTail?.before.length ?? 0) +
      (scan?.escapeTail?.after.length ?? 0) +
      (scan?.oscTitle?.title?.length ?? 0))
  )
}

export function retainedSeedBytes(data: string, metadata: HeadlessSeedMetadata): number {
  return (
    2 * (data.length + (metadata.cwd?.length ?? 0)) +
    (metadata.oscLinks?.reduce((sum, link) => sum + link.uri.length * 2 + 24, 0) ?? 0)
  )
}

export class HeadlessEmulatorGate {
  private readonly waiting = new Set<PendingHeadlessTerminal>()
  private readonly pending = new Map<string, PendingHeadlessTerminal>()
  private bytes = 0
  private operations = 0
  private loading = false
  private retriesExhausted = false

  constructor(
    private readonly models: Map<string, Model>,
    private readonly onFailure: (ptyId: string) => void
  ) {}

  has(ptyId: string): boolean {
    return this.models.has(ptyId) || this.pending.has(ptyId)
  }

  get(ptyId: string): HeadlessTerminalModel | undefined {
    return this.models.get(ptyId) ?? this.pending.get(ptyId)
  }

  async run(ptyId: string, op: (state: Model) => Promise<void>): Promise<void> {
    const model = this.get(ptyId)
    if (model instanceof PendingHeadlessTerminal) {
      return model.deferResult(op, undefined)
    }
    if (model) {
      return op(model)
    }
  }

  writes(ptyId: string): Promise<void> | undefined {
    const model = this.get(ptyId)
    return model instanceof PendingHeadlessTerminal
      ? model.ready.promise.then((state) => state?.writeChain)
      : model?.writeChain
  }

  hold(pending: PendingHeadlessTerminal, publish: (state: Model | null) => void): void {
    this.pending.delete(pending.ptyId)
    pending.cancelWaiters()
    pending.onHeldReady = publish
  }

  start(ptyId: string, create: CreateModel): HeadlessTerminalModel {
    const Emulator = getLoadedHeadlessEmulator()
    if (Emulator) {
      const state = create(Emulator)
      this.models.set(ptyId, state)
      return state
    }

    const pending = new PendingHeadlessTerminal(create, ptyId, (bytes) => {
      if (!this.waiting.has(pending)) {
        return false
      }
      if (this.bytes + bytes > MAX_BUFFERED_BYTES || this.operations >= MAX_BUFFERED_OPERATIONS) {
        this.cancel(pending)
        return false
      }
      this.bytes += bytes
      this.operations++
      pending.bytes += bytes
      return true
    })
    this.pending.set(ptyId, pending)
    this.waiting.add(pending)
    if (this.retriesExhausted && !isHeadlessEmulatorLoading()) {
      // An explicit preload or provider read can recover the loader. Don't retry on every byte.
      this.cancel(pending)
    } else if (!this.loading) {
      this.loading = true
      void this.load()
    }
    return pending
  }

  dispose(ptyId: string): void {
    const pending = this.pending.get(ptyId)
    if (pending) {
      this.pending.delete(ptyId)
      this.cancel(pending)
    }
  }

  cancel(pending: PendingHeadlessTerminal): void {
    this.finish(pending, null)
  }

  private async load(): Promise<void> {
    let Emulator: HeadlessEmulatorClass | null = null
    for (let attempt = 0; attempt < 2 && this.waiting.size; attempt++) {
      try {
        Emulator = await loadHeadlessEmulator()
        break
      } catch {
        // One automatic retry also covers a lone seed with no subsequent live bytes.
      }
    }
    this.loading = false
    this.retriesExhausted = !Emulator && this.waiting.size > 0
    for (const pending of this.waiting) {
      let state: Model | null = null
      try {
        state = Emulator && pending.create(Emulator)
      } catch (error) {
        console.error('[terminal-model] creation failed', error)
      }
      this.finish(pending, state)
    }
  }

  private finish(pending: PendingHeadlessTerminal, state: Model | null): void {
    if (!this.waiting.delete(pending)) {
      return
    }
    this.bytes -= pending.bytes
    this.operations -= pending.operations.length
    const { ptyId } = pending
    if (pending.onHeldReady) {
      pending.onHeldReady(state)
    } else if (this.pending.get(ptyId) === pending) {
      this.pending.delete(ptyId)
      if (state) {
        this.models.set(ptyId, state)
      } else {
        this.onFailure(ptyId)
      }
    }
    if (state) {
      for (const op of pending.operations) {
        try {
          op(state)
        } catch (error) {
          console.error('[terminal-model] deferred operation failed', error)
        }
      }
    } else {
      pending.cancelWaiters()
    }
    pending.operations.length = 0
    pending.ready.resolve(state)
  }
}
