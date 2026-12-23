import { describe, expect, it, vi } from 'vitest'
import { AGENT_FINISH_DROPPED_BREADCRUMB } from '../../../shared/agent-status/contracts/agent-finish-drop-breadcrumb'
import { TERMINAL_WEBGL_DIAGNOSTIC_BREADCRUMB } from '../../../shared/terminal/diagnostics/terminal-webgl-diagnostics'
import { getCrashBreadcrumbSnapshot } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { recordRendererBreadcrumbFromRenderer } from './crash-reporting-renderer-breadcrumbs'

describe('recordRendererBreadcrumbFromRenderer', () => {
  it('keeps different atlas-loss reasons and outcomes separate and coalesces a repeated pair', () => {
    const origin = 'terminal-atlas-test'
    const name = TERMINAL_WEBGL_DIAGNOSTIC_BREADCRUMB
    const kind = 'webgl-atlas-poisoned'
    const first = { kind, reason: 'blank-page-glyph', outcome: 'reset', trigger: 'reveal' }
    const otherReason = { ...first, reason: 'empty-cached-glyph' }
    const otherOutcome = { ...first, outcome: 'refused' }

    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      for (const data of [first, otherReason, otherOutcome, first]) {
        recordRendererBreadcrumbFromRenderer({ name, data }, origin)
      }

      const stored = getCrashBreadcrumbSnapshot(origin).filter(
        (breadcrumb) => breadcrumb.name === name && breadcrumb.origin === origin
      )
      expect(stored.map((breadcrumb) => breadcrumb.data)).toEqual([
        { ...first, suppressedSinceLast: 1 },
        otherReason,
        otherOutcome
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('coalesces expected agent_finish_dropped causes per cause while preserving anomaly causes uncoalesced', () => {
    const origin = 'agent-finish-dropped-test'
    const name = AGENT_FINISH_DROPPED_BREADCRUMB
    const viewedFirst = { cause: 'viewed', workspaceId: 'ws-1', paneKey: 't1:p1' }
    const viewedRepeat = { cause: 'viewed', workspaceId: 'ws-2', paneKey: 't2:p2' }
    const muted = { cause: 'muted-workspace', workspaceId: 'ws-3', paneKey: 't3:p3' }
    const anomalyFirst = { cause: 'pane-not-live', workspaceId: 'ws-4', paneKey: 't4:p4' }
    const anomalySecond = { cause: 'pane-not-live', workspaceId: 'ws-5', paneKey: 't5:p5' }

    vi.useFakeTimers({ toFake: ['Date', 'performance'] })
    try {
      for (const data of [viewedFirst, viewedRepeat, muted, anomalyFirst, anomalySecond]) {
        recordRendererBreadcrumbFromRenderer({ name, data }, origin)
      }

      const stored = getCrashBreadcrumbSnapshot(origin).filter(
        (breadcrumb) => breadcrumb.name === name && breadcrumb.origin === origin
      )
      expect(stored.map((breadcrumb) => breadcrumb.data)).toEqual([
        { ...viewedRepeat, suppressedSinceLast: 1 },
        muted,
        anomalyFirst,
        anomalySecond
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
