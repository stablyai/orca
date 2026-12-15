import { compactBreadcrumbData } from '../crash-reporting/crash-breadcrumb-data'
import { recordRendererCrashBreadcrumb } from '../crash-reporting/crash-breadcrumb-recorder'
import type { RendererSurface } from './renderer-memory-sampling'

const INPUT_STALL_THRESHOLD_MS = 1_000
const INPUT_STALL_MIN_INTERVAL_MS = 15_000

export type EventTimingLikeEntry = {
  readonly name: string
  readonly duration: number
  readonly startTime: number
  readonly processingStart?: number
  readonly processingEnd?: number
}

export type InputStallBreakdown = {
  eventType: string
  durationMs: number
  inputDelayMs: number
  processingMs: number
  presentationDelayMs: number
}

type EventTimingObserverInit = PerformanceObserverInit & {
  durationThreshold?: number
}

let eventTimingObserver: PerformanceObserver | null = null
let lastInputStallReportedAt: number | null = null

export function summarizeEventTimingStall(entry: EventTimingLikeEntry): InputStallBreakdown | null {
  if (!Number.isFinite(entry.duration) || entry.duration < INPUT_STALL_THRESHOLD_MS) {
    return null
  }
  const startTime = Number.isFinite(entry.startTime) ? entry.startTime : 0
  const processingStart =
    typeof entry.processingStart === 'number' && Number.isFinite(entry.processingStart)
      ? entry.processingStart
      : startTime
  const processingEnd =
    typeof entry.processingEnd === 'number' && Number.isFinite(entry.processingEnd)
      ? entry.processingEnd
      : processingStart
  return {
    eventType: entry.name,
    durationMs: Math.round(entry.duration),
    inputDelayMs: Math.max(0, Math.round(processingStart - startTime)),
    processingMs: Math.max(0, Math.round(processingEnd - processingStart)),
    presentationDelayMs: Math.max(0, Math.round(startTime + entry.duration - processingEnd))
  }
}

export function startRendererInputStallSampling(getSurface: () => RendererSurface): void {
  if (
    eventTimingObserver ||
    typeof PerformanceObserver === 'undefined' ||
    !PerformanceObserver.supportedEntryTypes?.includes('event')
  ) {
    return
  }
  try {
    const observer = new PerformanceObserver((list) => {
      let worst: InputStallBreakdown | null = null
      for (const entry of list.getEntries() as readonly EventTimingLikeEntry[]) {
        const summary = summarizeEventTimingStall(entry)
        if (summary && (!worst || summary.durationMs > worst.durationMs)) {
          worst = summary
        }
      }
      if (!worst) {
        return
      }
      const now = performance.now()
      if (
        lastInputStallReportedAt !== null &&
        now - lastInputStallReportedAt < INPUT_STALL_MIN_INTERVAL_MS
      ) {
        return
      }
      lastInputStallReportedAt = now
      recordRendererCrashBreadcrumb(
        'renderer_input_stall',
        compactBreadcrumbData({
          rendererSurface: getSurface(),
          ...worst
        })
      )
    })
    const init: EventTimingObserverInit = {
      type: 'event',
      durationThreshold: INPUT_STALL_THRESHOLD_MS,
      buffered: false
    }
    observer.observe(init)
    eventTimingObserver = observer
  } catch {
    // Unsupported observer options must not disable other renderer diagnostics.
  }
}

export function resetRendererInputStallSampling(): void {
  eventTimingObserver?.disconnect()
  eventTimingObserver = null
  lastInputStallReportedAt = null
}
