import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../endpoint/identity/daemon-incarnation-evidence', () => ({
  probeDaemonProcessIdentity: vi.fn()
}))

import { probeDaemonProcessIdentity } from '../endpoint/identity/daemon-incarnation-evidence'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import { getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { killStaleDaemon } from './daemon-stale-kill'

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

const tempDirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('killStaleDaemon missing-pidPath exit drain wait', () => {
  it('waits out a retiring daemon exit drain when pidPath and socket are ENOENT, and aborts if it stays live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-exit-drain-'))
    tempDirs.push(dir)
    const socketPath = getDaemonSocketPath(dir, PROTOCOL_VERSION)
    const tokenPath = getDaemonTokenPath(dir, PROTOCOL_VERSION)
    const daemonPid = 4242429
    const owner = { pid: daemonPid, startedAtMs: 1_700_000_000_000, launchNonce: 'drain-nonce' }

    vi.mocked(probeDaemonProcessIdentity).mockResolvedValue({
      state: 'present',
      reason: 'macos_identity_match',
      evidenceSources: ['process_command_line']
    })

    // 1) Retiring daemon is live on the first check and exits on the next poll tick.
    let checks = 0
    const drainingKillSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === daemonPid && signal === 0) {
        checks += 1
        if (checks >= 2) {
          throw errno('ESRCH')
        }
        return true
      }
      return true
    })
    let confirmedAbsent = 0
    try {
      const result = await killStaleDaemon(dir, socketPath, tokenPath, PROTOCOL_VERSION, {
        expectedOwner: owner,
        exitDrainWaitMs: 1_000,
        onOwnerConfirmedAbsent: () => {
          confirmedAbsent += 1
        }
      })
      expect(result).toEqual({ killed: false, liveOwnerSurvived: false })
      expect(confirmedAbsent).toBe(1)
      expect(checks).toBeGreaterThanOrEqual(2)
    } finally {
      drainingKillSpy.mockRestore()
    }

    // 2) Daemon that stays live past exitDrainWaitMs still blocks replacement (liveOwnerSurvived: true).
    const stuckKillSpy = vi.spyOn(process, 'kill').mockImplementation(() => true)
    let stuckAbsent = 0
    try {
      const result = await killStaleDaemon(dir, socketPath, tokenPath, PROTOCOL_VERSION, {
        expectedOwner: owner,
        exitDrainWaitMs: 120,
        onOwnerConfirmedAbsent: () => {
          stuckAbsent += 1
        }
      })
      expect(result).toEqual({ killed: false, liveOwnerSurvived: true })
      expect(stuckAbsent).toBe(0)
    } finally {
      stuckKillSpy.mockRestore()
    }
  })
})
