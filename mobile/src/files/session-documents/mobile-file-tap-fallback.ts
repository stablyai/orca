import type { TerminalFileTapFallback } from '../../terminal/webview/terminal-webview-contract'
import type { MobileFileTapFailure } from './mobile-file-tap-open'

// A slow or reconnect-queued probe must not fire a stale click on a redrawn TUI or pop the keyboard seconds later.
const MAX_TERMINAL_FILE_TAP_FALLBACK_AGE_MS = 1_000

type TerminalFileTapFailureResolutionOptions = {
  readonly failure: MobileFileTapFailure
  readonly fallback?: TerminalFileTapFallback
  readonly tapStartedAtMs: number
  readonly nowMs?: number
  readonly sourceTerminalInteractionGeneration?: number
  readonly currentTerminalInteractionGeneration?: number
  readonly sourceLiveInteractionGeneration?: number
  readonly currentLiveInteractionGeneration?: number
  readonly onFallbackTap: () => void
  readonly onFallbackClick: (bytes: string) => void
  readonly onReportFailure: (failure: MobileFileTapFailure) => void
}

export function resolveTerminalFileTapFailure(
  options: TerminalFileTapFailureResolutionOptions
): void {
  const { failure, fallback } = options
  // Guess-only probe errors (e.g. shell `$` tokens on SSH/EACCES) fall back instead of toasting; open failures on resolved files still report.
  const shouldFallback =
    failure.kind === 'unresolved' ||
    (failure.kind === 'failed' && !failure.resolved && fallback?.guessOnly === true)
  if (shouldFallback) {
    if (!fallback || fallback.type === 'none') {
      return
    }
    const ageMs = (options.nowMs ?? Date.now()) - options.tapStartedAtMs
    if (
      ageMs < 0 ||
      ageMs > MAX_TERMINAL_FILE_TAP_FALLBACK_AGE_MS ||
      (options.sourceTerminalInteractionGeneration !== undefined &&
        options.currentTerminalInteractionGeneration !==
          options.sourceTerminalInteractionGeneration) ||
      (options.sourceLiveInteractionGeneration !== undefined &&
        options.currentLiveInteractionGeneration !== options.sourceLiveInteractionGeneration)
    ) {
      return
    }
    if (fallback.type === 'click') {
      options.onFallbackClick(fallback.bytes)
    } else {
      options.onFallbackTap()
    }
    return
  }
  if (failure.kind === 'failed') {
    options.onReportFailure(failure)
  }
}
