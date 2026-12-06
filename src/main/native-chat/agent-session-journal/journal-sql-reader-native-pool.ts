import type { Serializable } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { JOURNAL_SQL_READERS } from './journal-sql-reader-requests'
import type { RustReaderChildProcess, SpawnRustReaderChild } from './journal-sql-reader-rust-worker'

type NativeReaderFrame = { id: number; operation: Serializable }

class NativeReaderSlot extends EventEmitter implements RustReaderChildProcess {
  readonly stderr = null
  exitCode: number | null = null
  readonly signalCode = null
  referenced = true

  constructor(
    private readonly pool: NativeReaderPool,
    readonly lane: number
  ) {
    super()
  }

  get connected(): boolean {
    return this.exitCode === null && this.pool.child.connected
  }

  send(message: Serializable): boolean {
    if (typeof message !== 'object' || message === null) {
      throw new Error('Invalid native journal reader request')
    }
    if ('type' in message && message.type === 'shutdown') {
      this.pool.release(this)
      return true
    }
    if (
      !('id' in message) ||
      typeof message.id !== 'number' ||
      !('operation' in message) ||
      typeof message.operation !== 'object' ||
      message.operation === null
    ) {
      throw new Error('Missing native journal reader request id')
    }
    return this.pool.send(this, { id: message.id, operation: message.operation })
  }

  ref(): void {
    this.referenced = true
    this.pool.updateRef()
  }

  unref(): void {
    this.referenced = false
    this.pool.updateRef()
  }

  kill(): boolean {
    return this.pool.child.kill()
  }

  exit(code: number): void {
    if (this.exitCode === null) {
      this.exitCode = code
      this.emit('exit', code)
    }
  }
}

class NativeReaderPool {
  private readonly slots = new Map<number, NativeReaderSlot>()
  private readonly pending = new Map<number, { slot: NativeReaderSlot; id: number }>()
  private readonly preparations = new Map<string, number>()
  private nextId = 0
  private ready = false

  constructor(
    readonly child: RustReaderChildProcess,
    private readonly evict: () => void,
    private readonly stop: (child: RustReaderChildProcess) => Promise<void>
  ) {
    child.stderr?.on('data', (chunk: Buffer) =>
      console.error('[Orca chat reader]', String(chunk).trimEnd())
    )
    child.on('message', (message) => this.receive(message))
    child.on('error', (error) => {
      for (const slot of this.slots.values()) {
        slot.emit('error', error)
      }
    })
    child.once('exit', (code) => {
      this.evict()
      this.pending.clear()
      for (const slot of this.slots.values()) {
        slot.exit(code ?? 1)
      }
      this.slots.clear()
    })
  }

  open(): NativeReaderSlot {
    for (let lane = 0; lane < JOURNAL_SQL_READERS; lane += 1) {
      if (this.slots.has(lane)) {
        continue
      }
      const slot = new NativeReaderSlot(this, lane)
      this.slots.set(lane, slot)
      this.updateRef()
      if (this.ready) {
        queueMicrotask(() => {
          if (slot.connected) {
            slot.emit('message', { type: 'ready' })
          }
        })
      }
      return slot
    }
    throw new Error('Native journal reader pool has no available slot')
  }

  send(slot: NativeReaderSlot, message: NativeReaderFrame): boolean {
    const transportId = ++this.nextId
    const operation = this.mapPreparationId(slot.lane, message.id, transportId, message.operation)
    this.pending.set(transportId, { slot, id: message.id })
    try {
      return this.child.send({ ...message, id: transportId, lane: slot.lane, operation })
    } catch (error) {
      this.pending.delete(transportId)
      throw error
    }
  }

  private mapPreparationId(
    lane: number,
    slotId: number,
    transportId: number,
    operation: Serializable
  ): Serializable {
    if (typeof operation !== 'object' || operation === null || !('kind' in operation)) {
      return operation
    }
    const op = operation
    if (op.kind === 'fork-prepare' || op.kind === 'conversion-prepare') {
      this.preparations.set(`${lane}:${slotId}`, transportId)
      return operation
    }
    if (
      (op.kind === 'fork-next' || op.kind === 'fork-release') &&
      'preparationId' in op &&
      typeof op.preparationId === 'number'
    ) {
      const key = `${lane}:${op.preparationId}`
      const mapped = this.preparations.get(key)
      if (op.kind === 'fork-release') {
        this.preparations.delete(key)
      }
      return mapped === undefined ? operation : { ...op, preparationId: mapped }
    }
    if (
      (op.kind === 'conversion-page' || op.kind === 'conversion-release') &&
      'conversionId' in op &&
      typeof op.conversionId === 'number'
    ) {
      const key = `${lane}:${op.conversionId}`
      const mapped = this.preparations.get(key)
      if (op.kind === 'conversion-release') {
        this.preparations.delete(key)
      }
      return mapped === undefined ? operation : { ...op, conversionId: mapped }
    }
    return operation
  }

  private receive(message: unknown): void {
    if (typeof message !== 'object' || message === null || !('type' in message)) {
      return
    }
    if ('id' in message && typeof message.id === 'number') {
      const pending = this.pending.get(message.id)
      if (pending) {
        this.pending.delete(message.id)
        if (message.type === 'failed' && 'retire' in message && message.retire === true) {
          pending.slot.emit('message', {
            type: 'failed',
            error: 'error' in message && message.error
          })
          this.release(pending.slot)
          return
        }
        const reply = { ...message, id: pending.id }
        if (message.type === 'database' && 'result' in message) {
          pending.slot.emit('message', { ...reply, result: decodeDatabaseResult(message.result) })
        } else {
          pending.slot.emit('message', reply)
        }
      }
      return
    }
    if (message.type === 'ready') {
      this.ready = true
    }
    for (const slot of this.slots.values()) {
      slot.emit('message', message)
    }
  }

  release(slot: NativeReaderSlot): void {
    if (this.slots.get(slot.lane) !== slot) {
      return
    }
    this.slots.delete(slot.lane)
    for (const [id, pending] of this.pending) {
      if (pending.slot === slot) {
        this.pending.delete(id)
      }
    }
    if (this.slots.size === 0) {
      this.evict()
      void this.stop(this.child).finally(() => slot.exit(0))
    } else {
      for (const key of this.preparations.keys()) {
        if (key.startsWith(`${slot.lane}:`)) {
          this.preparations.delete(key)
        }
      }
      try {
        this.child.send({ type: 'reset-lane', lane: slot.lane })
      } catch {
        this.child.kill()
      }
      this.updateRef()
      slot.exit(0)
    }
  }

  updateRef(): void {
    for (const slot of this.slots.values()) {
      if (slot.referenced) {
        this.child.ref()
        return
      }
    }
    this.child.unref()
  }
}

function decodeDatabaseResult(result: unknown): unknown {
  if (
    typeof result === 'object' &&
    result !== null &&
    'kind' in result &&
    result.kind === 'stored-output-prepared' &&
    'outputBlob' in result &&
    typeof result.outputBlob === 'object' &&
    result.outputBlob !== null
  ) {
    return { ...result, outputBlob: Uint8Array.from(Object.values(result.outputBlob)) }
  }
  return result
}

export function shareNativeJournalReader(
  spawn: SpawnRustReaderChild,
  stop: (child: RustReaderChildProcess) => Promise<void>
): SpawnRustReaderChild {
  const pools = new Map<string, NativeReaderPool>()
  return (binary, workerData) => {
    const key = JSON.stringify([binary, workerData.filename, workerData.originalFilename])
    let pool = pools.get(key)
    if (!pool) {
      const evict = (): void => {
        if (pools.get(key) === pool) {
          pools.delete(key)
        }
      }
      pool = new NativeReaderPool(spawn(binary, workerData), evict, stop)
      pools.set(key, pool)
    }
    return pool.open()
  }
}
