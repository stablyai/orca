import { describe, expect, it } from 'vitest'
import { isOrcaMemoryComplete } from './orca-memory-completeness'

const base = {
  appComplete: true,
  hostRowCount: 500,
  platform: 'darwin' as const,
  memoryMetric: 'footprint',
  daemonPid: 50,
  knownDaemonPid: 50,
  knownDaemonPidAtEnd: 50,
  daemonPidAtEnd: 50
}

describe('isOrcaMemoryComplete', () => {
  it('is complete with every reading, footprints on macOS and a resolved daemon', () => {
    expect(isOrcaMemoryComplete(base)).toBe(true)
  })

  it('an RSS-only macOS sweep is not complete; RSS is the metric elsewhere', () => {
    expect(isOrcaMemoryComplete({ ...base, memoryMetric: 'rss' })).toBe(false)
    expect(isOrcaMemoryComplete({ ...base, platform: 'linux', memoryMetric: 'rss' })).toBe(true)
  })

  it('needs one daemon identity named by both sources', () => {
    // Nothing proves a daemon absent: both null is unresolved too.
    expect(
      isOrcaMemoryComplete({
        ...base,
        daemonPid: null,
        knownDaemonPid: null,
        knownDaemonPidAtEnd: null,
        daemonPidAtEnd: null
      })
    ).toBe(false)
    // A pid file while no daemon is authenticated (starting, degraded): unresolved, not complete.
    expect(isOrcaMemoryComplete({ ...base, knownDaemonPid: null, knownDaemonPidAtEnd: null })).toBe(
      false
    )
    // The authenticated daemon changed while the sweep ran.
    expect(isOrcaMemoryComplete({ ...base, knownDaemonPidAtEnd: 51 })).toBe(false)
    // A replacement daemon published its pid file before the authenticated identity moved.
    expect(isOrcaMemoryComplete({ ...base, daemonPidAtEnd: 51 })).toBe(false)
    // A daemon is authenticated but the pid file is missing or unreadable.
    expect(isOrcaMemoryComplete({ ...base, daemonPid: null })).toBe(false)
    // A restart in progress: the file and the authenticated daemon disagree.
    expect(isOrcaMemoryComplete({ ...base, daemonPid: 51 })).toBe(false)
  })

  it('a missing Orca row or an empty host read is not complete', () => {
    expect(isOrcaMemoryComplete({ ...base, appComplete: false })).toBe(false)
    expect(isOrcaMemoryComplete({ ...base, hostRowCount: 0 })).toBe(false)
  })
})
