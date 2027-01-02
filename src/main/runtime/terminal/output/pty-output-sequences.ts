import {
  rebaseEndpointLosses,
  translateProviderSnapshotSequence,
  reconcileContinuedProviderOffset,
  takeEndpointLossesForAttach,
  providerSnapshotLead,
  recordEndpointLoss
} from './provider-sequence-reconciliation'
import type { AttachProviderSequence, EndpointLoss } from './provider-sequence-reconciliation'

/** What synchronizing with the provider found out about the stream it numbered. */
type SynchronizedOutputSequence = {
  sequence: number
  wasReconciled: boolean
  /** Output may have crossed the attach unseen, so only a full snapshot is safe. */
  snapshotMayCoverMissingState: boolean
  /** Where the stream before this attach broke. */
  lossSequence: number | undefined
}

/** The process a provider reset replaced: whether main had one, and output printed since the spawn. */
export type ReplacedProcessOutput = { replacesExisting: boolean; postSpawnSequence: number }

/** Counts each PTY's output in main's numbering and maps the terminal provider's numbering onto it. */
export class PtyOutputSequences {
  private readonly sequences = new Map<string, number>()
  private readonly reconciledPtys = new Set<string>()
  private readonly providerOffsets = new Map<string, number>()
  private readonly numberings = new Map<string, number>()
  private lastNumbering = 0
  /** PTYs awaiting provider-offset re-anchor after endpoint loss, oldest loss first. */
  private readonly endpointLosses = new Map<string, EndpointLoss[]>()
  /** The daemon's output count when main reattached to a running process, in the daemon's numbering. */
  private readonly reattachedSequences = new Map<string, number>()
  /** Where main last missed output the current process printed. */
  private readonly gapSequences = new Map<string, number>()

  of(ptyId: string): number {
    return this.sequences.get(ptyId) ?? 0
  }

  has(ptyId: string): boolean {
    return this.sequences.has(ptyId)
  }

  /** Changes when a position noted earlier no longer means the same output. */
  numberingOf(ptyId: string): number {
    return this.numberings.get(ptyId) ?? 0
  }

  private startNumbering(ptyId: string): void {
    this.numberings.set(ptyId, ++this.lastNumbering)
  }

  /** Counts output just printed or lost, and returns the new position. */
  advance(ptyId: string, chars: number): number {
    const outputSequence = (this.sequences.get(ptyId) ?? 0) + chars
    this.sequences.set(ptyId, outputSequence)
    return outputSequence
  }

  noteGap(ptyId: string, droppedChars: number): void {
    // The daemon's snapshot counts the bytes it dropped, so skipping them would repeat live chunks.
    this.gapSequences.set(ptyId, this.advance(ptyId, Math.max(0, droppedChars)))
  }

  hasGap(ptyId: string): boolean {
    return this.gapSequences.has(ptyId)
  }

  /** The provider's output count when main reattached to a process already running. */
  reattachedAt(ptyId: string): number | undefined {
    return this.reattachedSequences.get(ptyId)
  }

  /** The PTYs whose numbering has been matched to their provider's. */
  reconciled(): ReadonlySet<string> {
    return this.reconciledPtys
  }

  /** The position in the provider's own numbering; undefined before the two are matched. */
  inProviderNumbering(ptyId: string): number | undefined {
    const offset = this.providerOffsets.get(ptyId) ?? 0
    return this.reconciledPtys.has(ptyId) ? this.of(ptyId) - offset : undefined
  }

  translateSnapshot(
    ptyId: string,
    snapshot: { value: number; connection?: number },
    runtimeSequenceAtSpawnStart?: number
  ): number {
    return translateProviderSnapshotSequence({
      providerOffset: this.providerOffsets.get(ptyId) ?? 0,
      providerSeq: snapshot.value,
      currentSequence: this.of(ptyId),
      // Before its first reconcile main counts in its own domain, which no loss anchors.
      losses: this.reconciledPtys.has(ptyId) ? this.endpointLosses.get(ptyId) : undefined,
      answeringConnection: snapshot.connection,
      runtimeSequenceAtSpawnStart
    })
  }

  /** Exact renderer-domain snapshot sequence for a continued attach; call synchronously before `synchronize`. */
  resolveSnapshot(
    ptyId: string,
    providerSequence: AttachProviderSequence,
    runtimeSequenceAtSpawnStart?: number
  ): number | undefined {
    if (
      providerSequence.generation !== 'continued' ||
      !this.reconciledPtys.has(ptyId) ||
      !Number.isFinite(providerSequence.value) ||
      providerSequence.value < 0
    ) {
      return undefined
    }
    // The cut is where the painted snapshot ends; add the lead after any loss cap so the cap cannot cancel it.
    return (
      this.translateSnapshot(ptyId, providerSequence, runtimeSequenceAtSpawnStart) +
      providerSnapshotLead(providerSequence)
    )
  }

  noteEndpointLoss(ptyId: string, lostConnection: number): void {
    this.endpointLosses.set(
      ptyId,
      recordEndpointLoss(this.endpointLosses.get(ptyId), {
        sequence: this.of(ptyId),
        connection: lostConnection
      })
    )
  }

  /** Matches main's numbering to the provider's. A reset runs `replaceProcess` before renumbering. */
  synchronize(
    ptyId: string,
    providerSequence: { value: number; generation: 'continued' | 'reset'; connection?: number },
    runtimeSequenceAtSpawnStart: number | undefined,
    replaceProcess: (replaced: ReplacedProcessOutput) => void
  ): SynchronizedOutputSequence | null {
    const spawnStart = runtimeSequenceAtSpawnStart ?? 0
    if (
      !Number.isFinite(providerSequence.value) ||
      providerSequence.value < 0 ||
      !Number.isFinite(spawnStart) ||
      spawnStart < 0
    ) {
      return null
    }
    const baseline = Math.floor(providerSequence.value)
    const currentSequence = this.of(ptyId)
    const sequenceAtSpawnStart = Math.min(currentSequence, Math.floor(spawnStart))
    const postSpawnSequence = currentSequence - sequenceAtSpawnStart
    const wasInitialized = this.reconciledPtys.has(ptyId)
    const lossBeforeSnapshot = takeEndpointLossesForAttach(
      this.endpointLosses,
      ptyId,
      providerSequence.connection
    )
    const replacesExistingRuntimeGeneration = wasInitialized || sequenceAtSpawnStart > 0
    const continued =
      providerSequence.generation === 'continued'
        ? reconcileContinuedProviderOffset({
            previousProviderOffset: this.providerOffsets.get(ptyId) ?? 0,
            baseline,
            currentSequence,
            wasInitialized,
            lossSequence: lossBeforeSnapshot?.sequence,
            runtimeSequenceAtSpawnStart
          })
        : null
    const providerOffset = continued ? continued.providerOffset : sequenceAtSpawnStart
    const providerBaseline = continued ? continued.providerBaseline : providerOffset + baseline

    if (providerSequence.generation === 'reset') {
      replaceProcess({ replacesExisting: replacesExistingRuntimeGeneration, postSpawnSequence })
    }

    const synchronizedSequence =
      providerSequence.generation === 'reset'
        ? currentSequence
        : wasInitialized
          ? currentSequence
          : providerBaseline + postSpawnSequence
    this.sequences.set(ptyId, synchronizedSequence)
    if (
      providerSequence.generation === 'reset' ||
      synchronizedSequence !== currentSequence ||
      providerOffset !== (this.providerOffsets.get(ptyId) ?? 0)
    ) {
      this.startNumbering(ptyId)
    }
    // A first continued attach renumbers main's stream; pending losses move with it.
    rebaseEndpointLosses(this.endpointLosses, ptyId, synchronizedSequence - currentSequence)
    if (providerSequence.generation === 'continued' && !wasInitialized) {
      this.reattachedSequences.set(ptyId, baseline)
    } else if (providerSequence.generation === 'reset') {
      this.reattachedSequences.delete(ptyId)
      // The new process can already have lost output before its spawn reply arrives.
      if ((this.gapSequences.get(ptyId) ?? 0) <= sequenceAtSpawnStart) {
        this.gapSequences.delete(ptyId)
      }
    }
    this.reconciledPtys.add(ptyId)
    this.providerOffsets.set(ptyId, providerOffset)

    const snapshotMayCoverMissingState =
      (providerSequence.generation === 'continued' && !wasInitialized) ||
      (postSpawnSequence > 0 &&
        providerSequence.generation === 'reset' &&
        replacesExistingRuntimeGeneration) ||
      Boolean(continued?.missingDetachedOutput)
    return {
      sequence: synchronizedSequence,
      wasReconciled: wasInitialized,
      snapshotMayCoverMissingState,
      lossSequence: lossBeforeSnapshot?.sequence
    }
  }

  forget(ptyId: string): void {
    this.numberings.delete(ptyId)
    this.sequences.delete(ptyId)
    this.reconciledPtys.delete(ptyId)
    this.providerOffsets.delete(ptyId)
    this.endpointLosses.delete(ptyId)
    this.reattachedSequences.delete(ptyId)
    this.gapSequences.delete(ptyId)
  }
}
