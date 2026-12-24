// Perf contract for PR #81170: bounds session workflow-outcome sends and keeps unsampled/capped editor reads at zero tab visits.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'

const SAMPLED = '00a1b2c3-4444-4555-8666-777788889999'
const UNSAMPLED = 'ff112233-4444-4555-8666-777788889999'
const SAMPLED_TEL = { optedIn: true, installId: SAMPLED }
const R = '../../renderer/src'
const load = <T>(rel: string) => vi.importActual<T>(`${R}/${rel}`)

type U = unknown
type WoMod = {
  recordGitRemote: (t: U, op: string, st: string, res: string) => void
  recordGitRemoteError: (t: U, op: string, st: string, err: U) => void
}
type ReadsMod = {
  readEditorPanelFileContent: (k: string, o: U, fn: () => Promise<U>) => Promise<U>
  observeExternalReadSuccess: (op: string, o: U, s: U, id: string, r: U) => void
  observeExternalReadError: (op: string, o: U, s: U, id: string, e: U) => void
}

const mkSettings = (installId: string) => ({
  ...getDefaultSettings('/home'),
  telemetry: { optedIn: true, installId, existedBeforeTelemetryRelease: false }
})

describe('workflow outcome telemetry performance contracts', () => {
  const tracked: { name: string; props: Record<string, U> }[] = []

  beforeEach(() => {
    vi.resetModules()
    tracked.length = 0
    const telemetryTrack = vi.fn((name: string, props: Record<string, U>) => {
      tracked.push({ name, props })
      return Promise.resolve(true)
    })
    vi.stubGlobal('window', { api: { telemetryTrack } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([10, 100])('bounds sends to one per outcome class across %i repeats', async (repeats) => {
    const wo = await load<WoMod>('diagnostics/telemetry/workflow-outcomes')
    for (let i = 0; i < repeats; i++) {
      wo.recordGitRemote(SAMPLED_TEL, 'sync', 'pull', 'success')
      wo.recordGitRemoteError(SAMPLED_TEL, 'sync', 'push', new Error('Could not resolve host'))
    }
    expect(tracked).toHaveLength(2)
  })

  it.each([10, 100])('skips open-tab scans when unsampled or capped (%i tabs)', async (tabs) => {
    const reads = await load<ReadsMod>('components/editor/loading/editor-panel-file-reads')
    let visited = 0
    const openFiles = Array.from({ length: tabs }, (_, i) => ({
      get id() {
        return (visited++, `f${i}`)
      },
      isDirty: false
    }))
    const targetId = `f${tabs - 1}`
    const enoent = new Error('ENOENT')
    const tooLarge = new Error('file_too_large')
    const unsampled = { openFiles, settings: mkSettings(UNSAMPLED) }
    const gen1 = { externalEventGeneration: 1 }
    reads.observeExternalReadSuccess('content', gen1, unsampled, targetId, {})
    reads.observeExternalReadError('diff', gen1, unsampled, targetId, enoent)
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
    reads.observeExternalReadError('content', opts, sampled, targetId, enoent)
    repeat(() => reads.observeExternalReadError('content', opts, sampled, targetId, enoent), 1)
    reads.observeExternalReadSuccess('content', opts, sampled, targetId, first)
    repeat(() => reads.observeExternalReadSuccess('content', opts, sampled, targetId, first), 2)
    reads.observeExternalReadError('diff', opts, sampled, targetId, tooLarge)
    repeat(() => reads.observeExternalReadError('diff', opts, sampled, targetId, tooLarge), 3)
    reads.observeExternalReadError('diff', opts, sampled, targetId, enoent)
    expect(tracked.map((e) => [e.props.operation, e.props.result, e.props.reason])).toEqual([
      ['content', 'failed', 'missing'],
      ['content', 'success', undefined],
      ['diff', 'unsupported', undefined],
      ['diff', 'failed', 'missing']
    ])
  })
})
