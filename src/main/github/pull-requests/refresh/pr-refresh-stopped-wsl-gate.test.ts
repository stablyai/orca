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

let generation = 0
// The renderer drops timed bridge rows on blur and shows them again on focus.
async function blurThenFocus(): Promise<void> {
  reportVisiblePRRefreshCandidates([], ++generation, WINDOW_ID)
  reportVisiblePRRefreshCandidates([bridgeRow], ++generation, WINDOW_ID)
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
})
