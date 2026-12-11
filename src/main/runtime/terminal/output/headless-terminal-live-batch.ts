import { advancePartialEscapeTail } from '../../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import type { PreScannedHeadlessTerminalChunk } from './pty-chunk-osc-title-prescan'

/** Cap a single coalesced xterm.write batch so massive floods still yield between writes. */
const MAX_COALESCED_LIVE_BATCH_CHARS = 256 * 1024

export type HeadlessTerminalPendingLiveEntry = {
  data: string
  outputSequence: number
}

export type HeadlessTerminalPendingLiveBatch = {
  entries: HeadlessTerminalPendingLiveEntry[]
  totalChars: number
  outputObservedAt: number
  forwardQueryReplies: boolean
  preScanned?: PreScannedHeadlessTerminalChunk
  /** The exact writeChain promise created for this batch; any barrier op replaces writeChain. */
  chain: Promise<void>
}

/** Appends into an active pre-barrier batch if possible, or returns a new batch to schedule on writeChain. */
export function enqueueHeadlessLiveBatch(
  state: RuntimeHeadlessTerminal,
  data: string,
  outputSequence: number,
  outputObservedAt: number,
  forwardQueryReplies: boolean,
  preScanned?: PreScannedHeadlessTerminalChunk
): HeadlessTerminalPendingLiveBatch | null {
  const batch = state.pendingLiveBatch
  if (
    batch &&
    batch.chain === state.writeChain &&
    batch.forwardQueryReplies === forwardQueryReplies &&
    batch.totalChars + data.length <= MAX_COALESCED_LIVE_BATCH_CHARS
  ) {
    batch.entries.push({ data, outputSequence })
    batch.totalChars += data.length
    batch.outputObservedAt = outputObservedAt
    // Pre-scan metadata applies only to a single unmerged chunk.
    batch.preScanned = undefined
    return null
  }
  return {
    entries: [{ data, outputSequence }],
    totalChars: data.length,
    outputObservedAt,
    forwardQueryReplies,
    preScanned,
    chain: state.writeChain
  }
}

export async function consumeHeadlessLiveBatch(
  state: RuntimeHeadlessTerminal,
  batch: HeadlessTerminalPendingLiveBatch
): Promise<{
  mergedData: string
  finalOutputSequence: number
  preScanned?: PreScannedHeadlessTerminalChunk
} | null> {
  const { entries } = batch
  const finalOutputSequence = entries.at(-1)!.outputSequence
  let startIndex = 0
  if (state.rendererSeedSeq !== undefined) {
    while (
      startIndex < entries.length &&
      entries[startIndex]!.outputSequence <= state.rendererSeedSeq
    ) {
      const entry = entries[startIndex]!
      state.ownership.scan(entry.data)
      state.rendererSeedEscapeTail = advancePartialEscapeTail(
        state.rendererSeedEscapeTail ?? '',
        entry.data
      )
      state.outputSequence = entry.outputSequence
      startIndex += 1
    }
    if (startIndex >= entries.length) {
      return null
    }
    const escapeTail = state.rendererSeedEscapeTail
    state.rendererSeedSeq = undefined
    state.rendererSeedEscapeTail = undefined
    if (escapeTail) {
      await state.emulator.write(escapeTail)
    }
  }
  const mergedData =
    startIndex === entries.length - 1
      ? entries[startIndex]!.data
      : entries
          .slice(startIndex)
          .map((entry) => entry.data)
          .join('')
  return {
    mergedData,
    finalOutputSequence,
    preScanned: startIndex === 0 ? batch.preScanned : undefined
  }
}
