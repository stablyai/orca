import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ps from '#shared/process-observation/darwin/libproc-process-table'
import { sweepOrphanedProviderGroup } from './provider-group-orphan-guard'
import { readPosixProcessRow, type ProviderProcessRow } from './provider-process-row-read'

const MATCHING_ROW = '4242 1 4242 Thu Sep  3 16:02:01 2026\n'
const IDENTITY_ROW: ProviderProcessRow = {
  pid: 4242,
  ppid: 1,
  pgid: 4242,
  startedAt: '2026-09-03T16:02:01.000Z',
  startResolution: 'second'
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('readPosixProcessRow', () => {
  it('refuses to kill from a timed-out, signalled, truncated, or non-zero ps read while keeping clean reads', async () => {
    const runPs = vi.spyOn(ps, 'runPsInProcess')
    const readProcessRow = (pid: number, resolution?: ProviderProcessRow['startResolution']) =>
      readPosixProcessRow(pid, resolution, 'darwin')
    const identity = { pgid: 4242, leader: IDENTITY_ROW, watcher: IDENTITY_ROW }

    runPs.mockResolvedValue({
      code: null,
      signal: 'SIGTERM',
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: true,
      outputTruncated: false
    })
    const timedOutSignals: (NodeJS.Signals | 0)[] = []
    expect(
      await sweepOrphanedProviderGroup(identity, {
        readProcessRow,
        signalGroup: (_pgid, signal) => {
          timedOutSignals.push(signal)
        }
      })
    ).toBe('refused')
    expect(timedOutSignals).toEqual([0])

    runPs.mockResolvedValueOnce({
      code: null,
      signal: 'SIGTERM',
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: true
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: true
    })
    expect(await readProcessRow(4242, 'second')).toBe('unverifiable')

    runPs.mockResolvedValueOnce({
      code: 1,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    expect(await readProcessRow(4242, 'second')).toBeNull()

    runPs.mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: MATCHING_ROW,
      stderr: '',
      timedOut: false,
      outputTruncated: false
    })
    const cleanSignals: (NodeJS.Signals | 0)[] = []
    expect(
      await sweepOrphanedProviderGroup(identity, {
        readProcessRow,
        signalGroup: (_pgid, signal) => {
          cleanSignals.push(signal)
        }
      })
    ).toBe('killed')
    expect(cleanSignals).toEqual([0, 'SIGKILL'])
  })
})
