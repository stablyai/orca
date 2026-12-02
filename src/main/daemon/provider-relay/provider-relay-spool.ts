import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelaySpoolOptions } from './provider-relay-options'
import { SpoolFile } from './provider-relay-spool-file'
import { RECORD_OVERHEAD_BYTES, SpoolMemory, type HeldRecord } from './provider-relay-spool-memory'
import { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import { SpoolKeptTail } from './provider-relay-spool-kept-tail'
import { SpoolPressureTracker, type SpoolPressureInput } from './provider-relay-spool-pressure'
import { runSpoolFlowDelivery, type SpoolFlowHooks } from './provider-relay-spool-flow'
import { runSpoolLegacyAttach } from './provider-relay-spool-replay'

export const RELAY_SPOOL_MEMORY_CAP_BYTES = 1024 * 1024
export const RELAY_SPOOL_FILE_CAP_BYTES = 16 * 1024 * 1024

type SpoolMode = 'attached' | 'replaying' | 'detached'

/**
 * Seq-numbered stdout lines awaiting the client's ack. Attached, they live in memory; detached,
 * they are appended to a private file. Acks trim; the file goes once everything in it is acked.
 */
export class ProviderRelaySpool {
  private nextSeqValue = 1
  private acked = 0
  /** Records a lost spool file held; never sendable, so they don't hold the relay open. */
  private lostThrough = 0
  private readonly memory: SpoolMemory
  private readonly file: SpoolFile
  private mode: SpoolMode = 'detached'
  private flowControlled = false
  private attachGeneration = 0
  private readonly pressureState = new SpoolPressureTracker()
  /** The highest seq the client said it received; acked may stay below it while lines are kept. */
  private clientAcked = 0
  /** The client's last ack named a floor to keep (an open streamed item), held in memory first. */
  private keeping = false
  /**
   * A held replay's keep (the client can't save it yet): it moves to the file past the memory cap.
   * Any other attached keep stays in memory and is released as a cut at the cap.
   */
  private heldSpill: 'off' | 'memory' | 'file' = 'off'
  /** The last seq of kept lines dropped at a cap, so an attach can say its replay starts mid-item. */
  truncatedThrough = 0
  private disposed = false
  /** Ends the current attach's waits once it is superseded, so its call returns even on a stalled disk. */
  private cancelWait: (() => void) | null = null
  private deliveryWake: (() => void) | null = null
  private readonly reader = new SpoolReaderSlot()
  private readonly keptTail = new SpoolKeptTail()
  private readonly memoryCap: number
  private readonly fileCap: number

  constructor(private readonly options: ProviderRelaySpoolOptions) {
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

  /** Replay is done and new records go straight to the client. */
  get streaming(): boolean {
    return this.mode === 'attached'
  }

  /** True once spool-held bytes (including per-record overhead) reach its cap plus `extraBytes`. */
  exceedsCapBy(extraBytes: number): boolean {
    return this.pressureState.exceedsCapBy(this.pressureInput(false), extraBytes)
  }

  /** `utf8Bytes` is the line's size as read; it defaults to its length for callers that don't know it. */
  append(line: string, utf8Bytes = line.length): ProviderRelayRecord {
    const record: HeldRecord = {
      seq: this.nextSeqValue++,
      line,
      bytes: utf8Bytes + RECORD_OVERHEAD_BYTES
    }
    if (this.flowControlled) {
      this.memory.push(record)
      this.wakeDelivery()
    } else {
      if ((this.mode === 'detached' && !this.file.failed) || this.keepingLive) {
        this.writeToFile(record)
      } else {
        this.memory.push(record)
      }
      if (this.mode === 'attached') {
        this.options.deliver(record)
      }
    }
    this.updatePressure()
    return record
  }

  /**
   * The client received through `seq`. With `keepFrom`, lines from it on stay for a later attach to
   * replay: memory is freed through `seq`, and the kept lines move to the spool file.
   */
  ack(seq: number, keepFrom?: number, held = false): number {
    if (!Number.isSafeInteger(seq)) {
      return this.acked
    }
    const through = Math.min(seq, this.nextSeqValue - 1)
    // A late, older ack says nothing new and must not undo a later keep.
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
    // A floor past `seq` keeps nothing the client has; with a broken file, kept lines stay in memory.
    this.releaseThrough(floor === null ? through : Math.min(floor, through + 1) - 1)
    this.file.compactIfWasteful(this.fileCap)
    this.updatePressure(previouslyReleased, clientAdvanced)
    return this.acked
  }

  /** Records after the client's ack, in seq order; null when some of them are only in the file. */
  readonly unacked = (): readonly ProviderRelayRecord[] | null =>
    this.lostThrough > this.clientAcked
      ? null
      : this.keptTail.after(this.clientAcked, this.memory.after(this.clientAcked, 0) ?? [])

  /** Attached and keeping past the memory cap: new and held lines go to the file as well. */
  private get keepingLive(): boolean {
    return (
      this.keeping && this.heldSpill === 'file' && this.mode === 'attached' && !this.file.failed
    )
  }

  /** Memory records the client hasn't released move to the file in seq order, as on detach. */
  private spillMemory(): void {
    for (const record of this.memory.takeAll()) {
      void (this.file.failed ? this.memory.push(record) : this.writeToFile(record))
    }
  }

  /** Frees everything through `seq` from memory and the file; never moves backwards. */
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

  /** Replays records after `fromSeq` through `deliver`, then streams live; returns the last replayed seq. */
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

  /** Synchronously prepares a flow-controlled attach before returning its RPC reply. */
  beginFlowAttach(): number {
    return this.beginAttach(true)
  }

  runFlowDelivery(generation: number, fromSeq: number, hooks: SpoolFlowHooks): Promise<void> {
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

  /** A takeover holds live records back until its own replay, so none reaches the new client twice. */
  suspend(): void {
    this.clientAcked = this.acked
    // An earlier attach still replaying is superseded too, or it would keep sending to the new client.
    if (this.mode !== 'detached') {
      this.mode = 'replaying'
      this.flowControlled = false
      this.attachGeneration++
      this.stopWaiting()
    }
  }

  /** A retired file has nothing left to read, so attaches waiting on its reader go on. */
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

  /** An ended, detached relay writes nothing more; its fd closes and the file waits for a reader. */
  closeHandle(): void {
    this.file.closeWhenIdle(() => this.mode === 'detached')
  }

  private pressureInput(progressed: boolean): SpoolPressureInput {
    const latest = this.nextSeqValue - 1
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
      clientAcked: this.clientAcked,
      progressed,
      ackTargetSeq: this.flowControlled ? (this.options.ackTargetSeq?.() ?? latest) : latest
    }
  }

  /** Pause at the cap, resume below half of it, so acks near the cap don't flap the agent's stdout. */
  private updatePressure(previouslyReleased?: number, clientAdvanced = false): void {
    // A held replay's keep moves to the file at the memory cap, so the open's answer isn't stuck.
    if (
      !this.flowControlled &&
      this.heldSpill === 'memory' &&
      this.memory.bytes >= this.memoryCap &&
      !this.file.failed
    ) {
      this.heldSpill = 'file'
      this.spillMemory()
    }
    const cutEligible = this.keeping && this.mode === 'attached' && this.clientAcked > this.acked
    if (cutEligible && this.pressureState.shouldCutKept(this.pressureInput(false), true)) {
      this.truncatedThrough = this.clientAcked
      this.releaseThrough(this.clientAcked)
    }
    const progressed =
      clientAdvanced || (previouslyReleased !== undefined && this.acked > previouslyReleased)
    const evaluated = this.pressureState.evaluate(this.pressureInput(progressed))
    void (evaluated.pausedAckProgress && this.options.onPausedAckProgress?.())
    void (evaluated.ackWantedSeq !== null && this.options.onAckWanted?.(evaluated.ackWantedSeq))
    void (evaluated.pausedChanged && this.options.onPressureChanged(evaluated.paused))
  }

  private writeToFile(record: HeldRecord): void {
    this.keptTail.wrote(record, this.keepingLive && record.seq > this.clientAcked)
    // Past the engine's string limit: it and every later record stay in memory, so seq order holds.
    if (!this.file.write(record)) {
      this.memory.push(record)
    }
  }
}
