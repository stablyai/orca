// Perf contract for PR #81170: bounds session workflow-outcome sends and keeps unsampled/capped editor reads at zero tab visits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'

const SAMPLED = '00a1b2c3-4444-4555-8666-777788889999'
const UNSAMPLED = 'ff112233-4444-4555-8666-777788889999'
const SAMPLED_TEL = { optedIn: true, installId: SAMPLED }
const R = '../../renderer/src'
type U = unknown
type Fn = (...a: U[]) => U
const wo = await vi.importActual<Record<string, Fn>>(`${R}/diagnostics/telemetry/workflow-outcomes`)
const reads = await vi.importActual<Record<string, (...a: U[]) => Promise<U>>>(
  `${R}/components/editor/loading/editor-panel-file-reads`
)
const ext = await vi.importActual<Record<string, Fn>>(
  `${R}/components/editor/loading/editor-external-read-telemetry`
)
const mkSettings = (installId: string) => ({
  ...getDefaultSettings('/home'),
  telemetry: { optedIn: true, installId, existedBeforeTelemetryRelease: false }
})

describe('workflow outcome telemetry performance contracts', () => {
  const tracked: { name: string; props: Record<string, U> }[] = []
  beforeEach(() => {
    tracked.length = 0
    wo.__resetWorkflowOutcomeTelemetryForTests()
    const telemetryTrack = vi.fn((name: string, props: Record<string, U>) => {
      tracked.push({ name, props })
      return Promise.resolve(true)
    })
    vi.stubGlobal('window', { api: { telemetryTrack } })
  })
  afterEach(() => {
    wo.__resetWorkflowOutcomeTelemetryForTests()
    vi.unstubAllGlobals()
  })

  it.each([10, 100])('bounds sends to one per outcome class across %i repeats', (repeats) => {
    for (let i = 0; i < repeats; i++) {
      wo.recordGitRemote(SAMPLED_TEL, 'sync', 'pull', 'success')
      wo.recordGitRemoteError(SAMPLED_TEL, 'sync', 'push', new Error('Could not resolve host'))
    }
    expect(tracked).toHaveLength(2)
  })

  it.each([10, 100])('skips open-tab scans when unsampled or capped (%i tabs)', async (tabs) => {
    let visited = 0
    const openFiles = Array.from({ length: tabs }, (_, i) => ({
      get id() {
        return (visited++, `f${i}`)
      },
      isDirty: false
    }))
    const [targetId, enoent, tooLarge] = [
      `f${tabs - 1}`,
      new Error('ENOENT'),
      new Error('file_too_large')
    ]
    const unsampled = { openFiles, settings: mkSettings(UNSAMPLED) }
    const gen1 = { externalEventGeneration: 1 }
    ext.observeExternalReadSuccess('content', gen1, unsampled, targetId, {})
    ext.observeExternalReadError('diff', gen1, unsampled, targetId, enoent)
    expect(visited).toBe(0)

    const sampled = { openFiles, settings: mkSettings(SAMPLED) }
    const startRead = vi.fn(async () => ({ content: 'fresh', isBinary: false }))
    const opts = { force: true, externalEventGeneration: 2 }
    const [first] = await Promise.all(
      Array.from({ length: tabs }, () => reads.readEditorPanelFileContent('k', opts, startRead))
    )
    expect(startRead).toHaveBeenCalledTimes(1)
    const repeat = (fn: () => void, count: number) => {
      visited = 0
      for (let i = 0; i < tabs; i++) {
        fn()
      }
      expect([visited, tracked.length]).toEqual([0, count])
    }
    ext.observeExternalReadError('content', opts, sampled, targetId, enoent)
    repeat(() => ext.observeExternalReadError('content', opts, sampled, targetId, enoent), 1)
    ext.observeExternalReadSuccess('content', opts, sampled, targetId, first)
    repeat(() => ext.observeExternalReadSuccess('content', opts, sampled, targetId, first), 2)
    ext.observeExternalReadError('diff', opts, sampled, targetId, tooLarge)
    repeat(() => ext.observeExternalReadError('diff', opts, sampled, targetId, tooLarge), 3)
    ext.observeExternalReadError('diff', opts, sampled, targetId, enoent)
    expect(tracked.map((e) => [e.props.operation, e.props.result, e.props.reason])).toEqual([
      ['content', 'failed', 'missing'],
      ['content', 'success', undefined],
      ['diff', 'unsupported', undefined],
      ['diff', 'failed', 'missing']
    ])
  })
})
