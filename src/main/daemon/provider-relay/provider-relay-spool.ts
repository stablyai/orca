import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import { SpoolFile } from './provider-relay-spool-file'
import { RECORD_OVERHEAD_BYTES, SpoolMemory, type HeldRecord } from './provider-relay-spool-memory'
import { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import { SpoolKeptTail } from './provider-relay-spool-kept-tail'
import {
  SpoolPressureTracker,
  type ProviderRelaySpoolOptions as SpoolOptions
} from './provider-relay-spool-pressure'
import { runSpoolFlowDelivery, type SpoolFlowDriver } from './provider-relay-spool-flow'
import { runSpoolLegacyAttach } from './provider-relay-spool-replay'

/* oxlint-disable max-lines -- the public spool facade remains the compatibility boundary. */

export const RELAY_SPOOL_MEMORY_CAP_BYTES = 1024 * 1024
export const RELAY_SPOOL_FILE_CAP_BYTES = 16 * 1024 * 1024

type SpoolMode = 'attached' | 'replaying' | 'detached'

export class ProviderRelaySpool {
  private nextSeqValue = 1
  private acked = 0
  private lostThrough = 0
  private readonly memory: SpoolMemory
  private readonly file: SpoolFile
  private mode: SpoolMode = 'detached'
  private flowControlled = false
  private attachGeneration = 0
  private readonly pressureState = new SpoolPressureTracker()
  private clientAcked = 0
  private keeping = false
  private heldSpill: 'off' | 'memory' | 'file' = 'off'
  truncatedThrough = 0
  private disposed = false
  private cancelWait: (() => void) | null = null
  private deliveryWake: (() => void) | null = null
  private readonly reader = new SpoolReaderSlot()
  private readonly keptTail = new SpoolKeptTail()
  private readonly memoryCap: number
  private readonly fileCap: number

  constructor(private readonly options: SpoolOptions) {
    this.memoryCap = options.memoryCapBytes ?? RELAY_SPOOL_MEMORY_CAP_BYTES
    this.memory = new SpoolMemory(this.memoryCap)
    this.file = new SpoolFile(options.path, {
      acked: () => this.acked,
      restore: (records) => {
        this.memory.merge(records)
        this.updatePressure()
      },
      pendingChanged: () => this.updatePressure()
    })
    this.fileCap = options.fileCapBytes ?? RELAY_SPOOL_FILE_CAP_BYTES
  }

  get nextSeq(): number {
    return this.nextSeqValue
  }

  get ackedSeq(): number {
    return this.acked
  }

  get drained(): boolean {
    return Math.max(this.acked, this.lostThrough) >= this.nextSeqValue - 1
  }

  get streaming(): boolean {
    return this.mode === 'attached'
  }

  exceedsCapBy(extraBytes: number): boolean {
    const [held, cap] = this.pressureState.pressure(this.pressureInput(), 0)
    return held >= cap + extraBytes
  }

  append(line: string, utf8Bytes = Buffer.byteLength(line, 'utf8')): ProviderRelayRecord {
    const record: HeldRecord = {
      seq: this.nextSeqValue++,
      line,
      bytes: utf8Bytes + RECORD_OVERHEAD_BYTES
    }
    if (this.mode === 'detached' && !this.file.failed) {
      this.writeToFile(record)
    } else if (this.flowControlled) {
      this.memory.push(record)
      this.wakeDelivery()
    } else if (this.keepingLive) {
      this.writeToFile(record)
      this.options.deliver(record)
    } else {
      this.memory.push(record)
      if (this.mode === 'attached') {
        this.options.deliver(record)
      }
    }
    this.updatePressure()
    return record
  }

  ack(seq: number, keepFrom?: number, held = false): number {
    if (!Number.isSafeInteger(seq)) {
      return this.acked
    }
    const through = Math.min(seq, this.nextSeqValue - 1)
    if (through < this.clientAcked) {
      return this.acked
    }
    const clientAdvanced = through > this.clientAcked
    const previouslyReleased = this.acked
    this.clientAcked = through
    this.keptTail.ackThrough(through)
    const floor = keepFrom !== undefined && Number.isSafeInteger(keepFrom) ? keepFrom : null
    this.keeping = floor !== null
    this.heldSpill = held && this.keeping ? (this.heldSpill === 'file' ? 'file' : 'memory') : 'off'
    this.releaseThrough(floor === null ? through : Math.min(floor, through + 1) - 1)
    this.file.compactIfWasteful(this.fileCap)
    this.pressureState.onAck(this.clientAcked)
    this.updatePressure(previouslyReleased, clientAdvanced)
    return this.acked
  }

  readonly unacked = (): readonly ProviderRelayRecord[] | null =>
    this.lostThrough > this.clientAcked
      ? null
      : this.keptTail.after(this.clientAcked, this.memory.after(this.clientAcked, 0) ?? [])

  private get keepingLive(): boolean {
    return (
      this.keeping && this.heldSpill === 'file' && this.mode === 'attached' && !this.file.failed
    )
  }

  private spillMemory(): void {
    for (const record of this.memory.takeAll()) {
      void (this.file.failed ? this.memory.push(record) : this.writeToFile(record))
    }
  }

  private releaseThrough(seq: number): void {
    if (seq <= this.acked) {
      return
    }
    this.acked = seq
    this.memory.releaseThrough(seq)
    if (this.drained) {
      this.options.onDrained?.()
    }
    this.file.index.ackThrough(this.acked)
    if (this.file.index.lastSeq > 0 && this.acked >= this.file.index.lastSeq) {
      this.retireFile()
    }
  }

  attach(fromSeq: number): Promise<number> {
    const generation = this.beginAttach(false)
    return runSpoolLegacyAttach({
      path: this.options.path,
      fromSeq,
      acked: () => this.acked,
      nextSeq: () => this.nextSeqValue,
      file: this.file,
      memory: this.memory,
      reader: this.reader,
      current: () =>
        generation === this.attachGeneration && this.mode === 'replaying' && !this.disposed,
      setCancel: (cancel) => void (this.cancelWait = cancel),
      deliver: this.options.deliver,
      drained: this.options.drained,
      onLost: (fileLast) => this.handleFileLost(fileLast),
      onCaughtUp: () => {
        this.mode = 'attached'
        if (this.keepingLive) {
          this.spillMemory()
        }
        this.updatePressure()
      }
    })
  }

  beginFlowAttach(): number {
    return this.beginAttach(true)
  }

  runFlowDelivery(
    generation: number,
    fromSeq: number,
    hooks: Pick<
      SpoolFlowDriver,
      'deliverFile' | 'costFor' | 'waitForCredit' | 'consumeAndSend' | 'onCaughtUp'
    > & { isCurrent: () => boolean }
  ): Promise<void> {
    return runSpoolFlowDelivery({
      path: this.options.path,
      fromSeq,
      acked: () => this.acked,
      file: this.file,
      memory: this.memory,
      reader: this.reader,
      current: () =>
        generation === this.attachGeneration &&
        this.flowControlled &&
        !this.disposed &&
        hooks.isCurrent(),
      setCancel: (cancel) => void (this.cancelWait = cancel),
      setWake: (wake) => void (this.deliveryWake = wake),
      onLost: (fileLast) => this.handleFileLost(fileLast),
      onLive: () => {
        this.mode = 'attached'
        this.updatePressure()
      },
      ...hooks
    })
  }

  wakeDelivery(): void {
    const wake = this.deliveryWake
    this.deliveryWake = null
    wake?.()
  }

  private handleFileLost(fileLast: number): void {
    this.lostThrough = Math.max(this.lostThrough, fileLast)
    this.retireFile()
    this.options.onFileLost?.()
  }

  private beginAttach(flowControlled: boolean): number {
    this.stopWaiting()
    const generation = ++this.attachGeneration
    this.pressureState.resetForAttach(
      flowControlled,
      this.memory.bytes,
      this.memoryCap,
      Math.max(this.file.index.unackedBytes, this.file.pendingBytes),
      this.fileCap
    )
    this.flowControlled = flowControlled
    this.mode = 'replaying'
    this.heldSpill = 'off'
    this.clientAcked = this.acked
    this.updatePressure()
    return generation
  }

  suspend(): void {
    this.clientAcked = this.acked
    if (this.mode !== 'detached') {
      this.mode = 'replaying'
      this.flowControlled = false
      this.attachGeneration++
      this.stopWaiting()
    }
  }

  private retireFile(): void {
    this.file.remove()
    this.reader.wake()
  }

  private stopWaiting(): void {
    this.cancelWait?.()
    this.cancelWait = null
    this.wakeDelivery()
  }

  detach(): Promise<void> {
    if (this.mode === 'detached') {
      return this.file.io
    }
    this.mode = 'detached'
    this.flowControlled = false
    this.pressureState.resetForDetach()
    this.heldSpill = 'off'
    this.attachGeneration++
    this.stopWaiting()
    if (!this.file.failed) {
      this.spillMemory()
    }
    this.updatePressure()
    return this.file.io
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.flowControlled = false
    this.stopWaiting()
    this.memory.takeAll()
    await this.file.dispose()
  }

  closeHandle(): void {
    this.file.closeWhenIdle(() => this.mode === 'detached')
  }

  private updatePressure(previouslyReleased?: number, clientAdvanced = false): void {
    if (
      !this.flowControlled &&
      this.heldSpill === 'memory' &&
      this.memory.bytes >= this.memoryCap &&
      !this.file.failed
    ) {
      this.heldSpill = 'file'
      this.spillMemory()
    }
    const input = this.pressureInput()
    if (this.pressureState.shouldCutKept(input, this.keeping, this.clientAcked, this.acked)) {
      this.truncatedThrough = this.clientAcked
      this.releaseThrough(this.clientAcked)
    }
    const wasPaused = this.pressureState.paused
    const evaluated = this.pressureState.evaluate(input)
    const progressed =
      clientAdvanced || (previouslyReleased !== undefined && this.acked > previouslyReleased)
    if (wasPaused && evaluated.paused && progressed) {
      this.options.onPausedAckProgress?.()
    }
    if (evaluated.ackWantedSeq !== null) {
      this.options.onAckWanted?.(evaluated.ackWantedSeq)
    }
    if (evaluated.pausedChanged) {
      this.options.onPressureChanged(evaluated.paused)
    }
  }

  private pressureInput() {
    return {
      disposed: this.disposed,
      flowControlled: this.flowControlled,
      mode: this.mode,
      keepingLive: this.keepingLive,
      memory: this.memory,
      memoryCap: this.memoryCap,
      file: this.file,
      fileCap: this.fileCap,
      nextSeq: this.nextSeqValue,
      acked: this.acked,
      ackTargetSeq: this.options.ackTargetSeq?.() ?? this.nextSeqValue - 1
    }
  }

  private writeToFile(record: HeldRecord): void {
    this.keptTail.wrote(record, this.keepingLive && record.seq > this.clientAcked)
    // Past the engine's string limit: it and every later record stay in memory, so seq order holds.
    if (!this.file.write(record)) {
      this.memory.push(record)
    }
  }
}
