import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'
import type { SpoolFile } from './provider-relay-spool-file'
import type { SpoolMemory } from './provider-relay-spool-memory'
import type { SpoolReaderSlot } from './provider-relay-spool-reader-slot'
import type { SpoolKeptTail } from './provider-relay-spool-kept-tail'
import { SpoolPressureTracker } from './provider-relay-spool-pressure'

export type SpoolMode = 'attached' | 'replaying' | 'detached'

export abstract class ProviderRelaySpoolState {
  protected nextSeqValue = 1
  protected acked = 0
  protected lostThrough = 0
  protected readonly memory!: SpoolMemory
  protected readonly file!: SpoolFile
  protected mode: SpoolMode = 'detached'
  protected flowControlled = false
  protected attachGeneration = 0
  protected readonly pressureState = new SpoolPressureTracker()
  protected clientAcked = 0
  protected keeping = false
  protected heldSpill: 'off' | 'memory' | 'file' = 'off'
  /** Held bytes when close began, so close drain allows its allowance past an already-oversized line. */
  protected closeDrainHeld: number | null = null
  truncatedThrough = 0
  protected disposed = false
  protected cancelWait: (() => void) | null = null
  protected deliveryWake: (() => void) | null = null
  protected readonly reader!: SpoolReaderSlot
  protected readonly keptTail!: SpoolKeptTail
  protected readonly memoryCap!: number
  protected readonly fileCap!: number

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

  abstract beginCloseDrain(): void
  abstract exceedsCapBy(extraBytes: number): boolean
  abstract append(line: string, utf8Bytes?: number): ProviderRelayRecord
}
