import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { SpoolMemory } from './provider-relay-spool-memory'

export type ProviderRelaySpoolOptions = {
  path: string
  /** Called with each record while a client is attached, in seq order. */
  deliver: (record: ProviderRelayRecord) => void
  /** True asks the owner to stop reading the agent's stdout; the agent is never ended for size. */
  onPressureChanged: (paused: boolean) => void
  /** Resolves once the client's stream can take more, so a replay never floods its socket. */
  drained?: () => Promise<void>
  /** The detached file could not be read back; its records are gone and the owner ends the agent. */
  onFileLost?: () => void
  /** Unacked output reached half the memory cap: a client acking in batches should ack now. */
  onAckWanted?: (throughSeq: number) => void
  /** Upper bound for half-cap ack prompts (delivered seq for flow attachments, else latest seq). */
  ackTargetSeq?: () => number
  /** A release left nothing held, which can happen without an ack (a kept span let go at the cap). */
  onDrained?: () => void
  memoryCapBytes?: number
  fileCapBytes?: number
}

export type SpoolPressureInput = {
  disposed: boolean
  flowControlled: boolean
  mode: 'attached' | 'replaying' | 'detached'
  keepingLive: boolean
  memory: SpoolMemory
  memoryCap: number
  file: Pick<SpoolFile, 'index' | 'pendingBytes'>
  fileCap: number
  nextSeq: number
  acked: number
  ackTargetSeq: number
}

export type SpoolPressureResult = {
  pausedChanged: boolean
  paused: boolean
  ackWantedSeq: number | null
}

/** Tracks memory and file watermark hysteresis and ack-wanted crossings for a relay spool. */
export class SpoolPressureTracker {
  paused = false
  private memoryPaused = false
  private filePaused = false
  private ackAsked = false
  private ackAskedSeq = 0

  resetForAttach(flowControlled: boolean, fileHeld: number, fileCap: number): void {
    this.filePaused = flowControlled && this.paused && fileHeld >= fileCap / 2
    this.memoryPaused = false
    this.ackAsked = false
    this.ackAskedSeq = 0
  }

  resetForDetach(): void {
    this.memoryPaused = false
    this.filePaused = false
  }

  onAck(clientAcked: number): void {
    this.ackAsked = this.ackAsked && clientAcked < this.ackAskedSeq
  }

  holdsPause([held, cap]: [number, number]): boolean {
    return this.holdsWatermark(this.paused, held, cap)
  }

  pressure(input: SpoolPressureInput, releasedThrough: number): [held: number, cap: number] {
    const queued = input.file.pendingBytes
    const memory = input.memory.bytes - input.memory.bytesThrough(releasedThrough)
    if (input.mode !== 'detached' && !input.keepingLive) {
      return [memory + (input.mode === 'attached' ? queued : 0), input.memoryCap]
    }
    const unacked = input.file.index.unackedBytes - input.file.index.bytesThrough(releasedThrough)
    return [Math.max(unacked, queued) + memory, input.fileCap * (input.keepingLive ? 4 : 1)]
  }

  evaluate(input: SpoolPressureInput): SpoolPressureResult {
    let paused: boolean
    let ackWanted: boolean
    if (input.flowControlled) {
      const memHeld = input.memory.bytes
      const fileHeld = Math.max(input.file.index.unackedBytes, input.file.pendingBytes)
      this.memoryPaused =
        !input.disposed && this.holdsWatermark(this.memoryPaused, memHeld, input.memoryCap)
      this.filePaused =
        !input.disposed && this.holdsWatermark(this.filePaused, fileHeld, input.fileCap)
      paused = this.memoryPaused || this.filePaused
      ackWanted =
        input.mode === 'attached' &&
        (memHeld >= input.memoryCap / 2 || fileHeld >= input.fileCap / 2)
    } else {
      const [held, cap] = this.pressure(input, 0)
      paused = !input.disposed && this.holdsWatermark(this.paused, held, cap)
      ackWanted = input.mode === 'attached' && held >= cap / 2
    }
    let ackWantedSeq: number | null = null
    const target = Math.min(input.nextSeq - 1, input.ackTargetSeq)
    if (!ackWanted) {
      this.ackAsked = false
    } else if (
      !this.ackAsked &&
      target > this.ackAskedSeq &&
      (!input.flowControlled || target > input.acked)
    ) {
      this.ackAsked = true
      this.ackAskedSeq = target
      ackWantedSeq = target
    }
    const pausedChanged = paused !== this.paused
    this.paused = paused
    return { pausedChanged, paused, ackWantedSeq }
  }

  shouldCutKept(
    input: SpoolPressureInput,
    keeping: boolean,
    clientAcked: number,
    acked: number
  ): boolean {
    if (!keeping || input.mode !== 'attached' || clientAcked <= acked) {
      return false
    }
    if (input.flowControlled) {
      const memBefore = input.memory.bytes
      const memAfter = memBefore - input.memory.bytesThrough(clientAcked)
      const memCut =
        this.holdsWatermark(this.memoryPaused, memBefore, input.memoryCap) &&
        !this.holdsWatermark(this.memoryPaused, memAfter, input.memoryCap)
      const fileBefore = Math.max(input.file.index.unackedBytes, input.file.pendingBytes)
      const fileAfter = Math.max(
        input.file.index.unackedBytes - input.file.index.bytesThrough(clientAcked),
        input.file.pendingBytes
      )
      const fileCut =
        this.holdsWatermark(this.filePaused, fileBefore, input.fileCap) &&
        !this.holdsWatermark(this.filePaused, fileAfter, input.fileCap)
      return memCut || fileCut
    }
    return (
      this.holdsPause(this.pressure(input, 0)) &&
      !this.holdsPause(this.pressure(input, clientAcked))
    )
  }

  private holdsWatermark(paused: boolean, held: number, cap: number): boolean {
    return paused ? held >= cap / 2 : held >= cap
  }
}
