import {
  trimTerminalPartialLine,
  type TerminalPartialLine
} from '../output/tail/terminal-tail-partial-line'
import type { RuntimeTerminalWaitBlockedReason } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  readTerminalTailPreview,
  tailLineAt,
  type TerminalTailLineSource
} from '../output/tail/terminal-tail-state'
import { tailMayContainBlockedSignal } from '../output/tail/terminal-tail-sentinel-index'
import { findActionableTerminalWaitBlockedSignal } from './terminal-wait-detection'
import {
  findTerminalWaitBlockedSignal,
  terminalWaitBlockedSentinelRe
} from '../../agent-state-rules/blocked-text-layer'

type LazyPreview = string | (() => string)

function resolvePreview(preview: LazyPreview): string {
  return typeof preview === 'function' ? preview() : preview
}

function collectTrimmedWaitText(lines: TerminalTailLineSource, partialLine: string): string {
  const parts: string[] = []
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = tailLineAt(lines, index).trim()
    if (trimmed.length > 0) {
      parts.push(trimmed)
    }
  }
  if (partialLine.length > 0) {
    const trimmed = partialLine.trim()
    if (trimmed.length > 0) {
      parts.push(trimmed)
    }
  }
  return parts.join('\n')
}

export function buildTerminalWaitText(
  lines: TerminalTailLineSource,
  partialLine: TerminalPartialLine,
  preview: LazyPreview
): string {
  const waitText = collectTrimmedWaitText(lines, trimTerminalPartialLine(partialLine))
  // Readiness headers can fall outside the short preview.
  return waitText.length > 0 ? waitText : resolvePreview(preview)
}

export function readTerminalWaitText(record: {
  tailBuffer: TerminalTailLineSource
  tailPartialLine: TerminalPartialLine
  tailPreview: string | null
}): string {
  return buildTerminalWaitText(record.tailBuffer, record.tailPartialLine, () =>
    readTerminalTailPreview(record)
  )
}

export type TerminalTailWaitState = {
  waitText: string
  signal: { reason: RuntimeTerminalWaitBlockedReason; index: number } | null
  // Preview fallback changes every append and cannot seed the next cached tail state.
  fromTail: boolean
}

// Per-chunk caching avoids reparsing 256KiB tails; parse only candidate-bearing tails.
export function computeTerminalTailWaitState(
  lines: TerminalTailLineSource,
  partialLine: TerminalPartialLine,
  preview: LazyPreview
): TerminalTailWaitState {
  const partialText = trimTerminalPartialLine(partialLine)
  const tailInspection = inspectTerminalWaitTail(lines, partialText)
  if (!tailInspection.fromTail) {
    const resolvedPreview = resolvePreview(preview)
    return {
      waitText: resolvedPreview,
      signal: findActionableTerminalWaitBlockedSignal(resolvedPreview.toLowerCase()),
      fromTail: false
    }
  }
  if (!tailInspection.mayContainBlockedSignal) {
    // Signal-free chunks need no retained 256KiB waitText rebuild.
    return { waitText: '', signal: null, fromTail: true }
  }
  const tailText = collectTrimmedWaitText(lines, partialText)
  const fromTail = tailText.length > 0
  const waitText = fromTail ? tailText : resolvePreview(preview)
  return {
    waitText,
    signal: findActionableTerminalWaitBlockedSignal(waitText.toLowerCase()),
    fromTail
  }
}

function inspectTerminalWaitTail(
  lines: TerminalTailLineSource,
  partialLine: string
): { fromTail: boolean; mayContainBlockedSignal: boolean } {
  return {
    fromTail: hasVisibleTailLine(lines) || partialLine.trim().length > 0,
    // Absence requires a full scan; the ring index checks only newly produced lines.
    mayContainBlockedSignal:
      tailMayContainBlockedSignal(lines) || terminalWaitBlockedSentinelRe().test(partialLine)
  }
}

function hasVisibleTailLine(lines: TerminalTailLineSource): boolean {
  for (let index = 0; index < lines.length; index += 1) {
    if (tailLineAt(lines, index).trim().length > 0) {
      return true
    }
  }
  return false
}

// Reuse precomputed states to avoid another full-tail scan per chunk.
export function tailGainedNewerBlockedReason(
  previous: TerminalTailWaitState,
  next: TerminalTailWaitState,
  appendedText: string
): boolean {
  if (next.signal === null) {
    return false
  }
  // No blocked sentinel existed in the prior tail, so any signal now is genuinely new.
  if (previous.waitText.length === 0) {
    return true
  }
  // Uncovering an already-dismissed or scrolled-off blocker on a paste/redraw is not a newer prompt (#55072).
  const previousBlockedIndex =
    previous.signal?.index ??
    findTerminalWaitBlockedSignal(previous.waitText.toLowerCase())?.index ??
    -1
  const appendCandidateSignal = findActionableTerminalWaitBlockedSignal(
    `${previous.waitText}${appendedText}`.toLowerCase()
  )
  return appendCandidateSignal !== null && appendCandidateSignal.index > previousBlockedIndex
}
