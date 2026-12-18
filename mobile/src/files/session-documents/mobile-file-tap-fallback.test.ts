import { describe, expect, it } from 'vitest'
import {
  MAX_TERMINAL_FILE_TAP_FALLBACK_AGE_MS,
  resolveTerminalFileTapFailure
} from './mobile-file-tap-fallback'
import type { MobileFileTapFailure } from './mobile-file-tap-open'
import type { TerminalFileTapFallback } from '../../terminal/webview/terminal-webview-contract'

function runResolution(overrides: {
  failure: MobileFileTapFailure
  fallback?: TerminalFileTapFallback
  tapStartedAtMs?: number
  nowMs?: number
  sourceTerminalInteractionGeneration?: number
  currentTerminalInteractionGeneration?: number
  sourceLiveInteractionGeneration?: number
  currentLiveInteractionGeneration?: number
}) {
  const events: unknown[] = []
  resolveTerminalFileTapFailure({
    failure: overrides.failure,
    fallback: overrides.fallback,
    tapStartedAtMs: overrides.tapStartedAtMs ?? 1_000,
    nowMs: overrides.nowMs ?? 1_050,
    sourceTerminalInteractionGeneration: overrides.sourceTerminalInteractionGeneration ?? 3,
    currentTerminalInteractionGeneration: overrides.currentTerminalInteractionGeneration ?? 3,
    sourceLiveInteractionGeneration: overrides.sourceLiveInteractionGeneration ?? 1,
    currentLiveInteractionGeneration: overrides.currentLiveInteractionGeneration ?? 1,
    onFallbackTap: () => events.push({ kind: 'tap' }),
    onFallbackClick: (bytes) => events.push({ kind: 'click', bytes }),
    onReportFailure: (failure) => events.push({ kind: 'report', failure })
  })
  return events
}

describe('resolveTerminalFileTapFailure', () => {
  it('runs tap or click fallback for unresolved probes and failed guess-only probes without reporting file errors', () => {
    expect(
      runResolution({
        failure: { kind: 'unresolved', pathText: '$.ajax' },
        fallback: { type: 'tap', guessOnly: true }
      })
    ).toEqual([{ kind: 'tap' }])

    expect(
      runResolution({
        failure: { kind: 'failed', pathText: '$HOME/foo', message: 'Outside workspace' },
        fallback: { type: 'click', bytes: '\x1b[<0;1;4M\x1b[<0;1;4m', guessOnly: true }
      })
    ).toEqual([{ kind: 'click', bytes: '\x1b[<0;1;4M\x1b[<0;1;4m' }])

    expect(
      runResolution({
        failure: {
          kind: 'failed',
          pathText: 'src/routes/$postId.tsx',
          message: 'Open failed',
          resolved: true
        },
        fallback: { type: 'tap', guessOnly: true }
      })
    ).toEqual([
      {
        kind: 'report',
        failure: {
          kind: 'failed',
          pathText: 'src/routes/$postId.tsx',
          message: 'Open failed',
          resolved: true
        }
      }
    ])

    expect(
      runResolution({
        failure: { kind: 'failed', pathText: 'src/app.ts', message: 'Timed out' },
        fallback: { type: 'tap' }
      })
    ).toEqual([
      {
        kind: 'report',
        failure: { kind: 'failed', pathText: 'src/app.ts', message: 'Timed out' }
      }
    ])
  })

  it('drops deferred fallbacks that exceed the age bound or follow newer terminal or live-input interactions', () => {
    const base = {
      failure: { kind: 'unresolved' as const, pathText: '$.ajax' },
      fallback: { type: 'tap' as const, guessOnly: true }
    }

    expect(
      runResolution({
        ...base,
        tapStartedAtMs: 1_000,
        nowMs: 1_000 + MAX_TERMINAL_FILE_TAP_FALLBACK_AGE_MS + 1
      })
    ).toEqual([])
    expect(
      runResolution({
        ...base,
        sourceTerminalInteractionGeneration: 3,
        currentTerminalInteractionGeneration: 4
      })
    ).toEqual([])
    expect(
      runResolution({
        ...base,
        sourceLiveInteractionGeneration: 1,
        currentLiveInteractionGeneration: 2
      })
    ).toEqual([])
  })
})
