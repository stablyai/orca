import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'

const gate = vi.hoisted(() => ({ checks: 0 }))

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  wslDistroForPath: (path: string) => (path.startsWith('\\\\wsl.localhost\\') ? 'Ubuntu' : null),
  // Each check is one `wsl --list --running` once the 15 s running lease has lapsed.
  blockedWslDistroForPath: async () => {
    gate.checks += 1
    return { distro: 'Ubuntu', state: 'stopped' }
  }
}))

import { reportVisiblePRRefreshCandidates } from './pr-refresh-coordinator'
import { setPRRefreshRendererPort } from './pr-refresh-renderer-port'
import { noteWslDistroWoken } from '../../../wsl/discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../../../wsl/discovery/wsl-running-distro-cache'

const WINDOW_ID = 7
const repoPath = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
const bridgeRow: GitHubPRRefreshCandidate = {
  cacheKey: `local::${repoPath}::feature/x`,
  repoId: 'repo-1',
  repoPath,
  repoKind: 'git',
  worktreeId: `repo-1::${repoPath}::feature/x`,
  branch: 'feature/x',
  isBare: false,
  isSelected: false
}

// Fake clocks restart per test while the coordinator's holds persist: each case uses its own row.
function rowNamed(name: string): Partial<GitHubPRRefreshCandidate> {
  return {
    cacheKey: `local::${repoPath}::${name}`,
    worktreeId: `repo-1::${repoPath}::${name}`,
    branch: name
  }
}

let generation = 0
// The renderer drops timed bridge rows on blur and shows them again on focus.
async function blurThenFocus(row: GitHubPRRefreshCandidate = bridgeRow): Promise<void> {
  reportVisiblePRRefreshCandidates([], ++generation, WINDOW_ID)
  reportVisiblePRRefreshCandidates([row], ++generation, WINDOW_ID)
  await vi.advanceTimersByTimeAsync(1_000)
}

describe('a bridge PR row on a stopped distro', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    gate.checks = 0
    setPRRefreshRendererPort({ isRendererOpen: () => true, sendToTrustedUI: () => {} })
  })

  afterEach(() => {
    vi.useRealTimers()
    setPRRefreshRendererPort(null)
  })

  it('asks the distro gate once per row interval, not on every window refocus', async () => {
    reportVisiblePRRefreshCandidates([bridgeRow], ++generation, WINDOW_ID)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(gate.checks).toBe(1)

    // A refocus every 3 s for a minute: the unselected row's interval is 120 s.
    for (let i = 0; i < 20; i += 1) {
      await blurThenFocus()
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(gate.checks).toBe(1)

    await vi.advanceTimersByTimeAsync(60_000)
    await blurThenFocus()
    expect(gate.checks).toBe(2)
  })

  it('re-asks a stale no-PR row by 120 s, not after its 15 min interval', async () => {
    const noPR = {
      ...bridgeRow,
      ...rowNamed('no-pr'),
      cachedHasPR: false,
      cachedFetchedAt: Date.now() - 60 * 60_000
    }
    await blurThenFocus(noPR)
    expect(gate.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(119_000)
    await blurThenFocus(noPR)
    expect(gate.checks).toBe(2)
  })

  it('asks at most once a minute for a merged row, whose settled interval is under the lease', async () => {
    const merged = {
      ...bridgeRow,
      ...rowNamed('merged'),
      cachedHasPR: true,
      cachedPRState: 'merged' as const,
      cachedChecksStatus: 'success' as const,
      cachedFetchedAt: Date.now() - 60 * 60_000
    }
    // A refocus every 3 s inside the minute: 15 s holds would ask four times.
    for (let i = 0; i < 19; i += 1) {
      await blurThenFocus(merged)
      await vi.advanceTimersByTimeAsync(2_000)
    }
    expect(gate.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(3_000)
    await blurThenFocus(merged)
    expect(gate.checks).toBe(2)
  })

  it('lets the row read at once when main hears its distro started', async () => {
    const row = { ...bridgeRow, ...rowNamed('started') }
    await blurThenFocus(row)
    expect(gate.checks).toBe(1)
    await blurThenFocus(row)
    expect(gate.checks).toBe(1)

    noteWslDistroWoken('Ubuntu')
    await vi.advanceTimersByTimeAsync(0)
    await blurThenFocus(row)
    expect(gate.checks).toBe(2)
  })

  it('lets the row read at once when a confirmed running list names its distro', async () => {
    const row = { ...bridgeRow, ...rowNamed('listed') }
    await blurThenFocus(row)
    await blurThenFocus(row)
    expect(gate.checks).toBe(1)

    // Any reader's list counts, e.g. the external-start recheck.
    await resolveRunningWslDistros(async () => ['Ubuntu'])
    await blurThenFocus(row)
    expect(gate.checks).toBe(2)
  })
})
