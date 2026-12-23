import { expect, it } from 'vitest'
import { createLowCommitOomRecoveryGate } from './low-commit-oom-recovery-gate'

const COMMIT_LIMIT_EXIT_CODE = -1073741523
const ACCESS_VIOLATION_EXIT_CODE = -1073741819

it('gates a Windows STATUS_COMMITMENT_LIMIT crash after a recovered oom death under low commit', () => {
  const gate = createLowCommitOomRecoveryGate(
    () => ({
      systemMemoryPreGoneSwapFreeMB: 183,
      systemMemoryPreGoneSampleAgeMs: 2_000
    }),
    () => ({ systemMemorySwapFreeMB: 62 }),
    'win32'
  )

  const first: Electron.RenderProcessGoneDetails = { reason: 'oom', exitCode: -536870904 }
  expect(gate.assess(first, 10_000)).toBeNull()
  gate.recordRecoveredDeath(first, 10_000)

  const second: Electron.RenderProcessGoneDetails = {
    reason: 'crashed',
    exitCode: COMMIT_LIMIT_EXIT_CODE
  }
  expect(gate.assess(second, 16_000)).toEqual({
    availableCommitMB: 183,
    sincePreviousOomMs: 6_000,
    commitReading: 'pre-gone'
  })
})

it('records a Windows STATUS_COMMITMENT_LIMIT death as the first commit-OOM anchor', () => {
  const gate = createLowCommitOomRecoveryGate(
    () => ({}),
    () => ({ systemMemorySwapFreeMB: 62 }),
    'win32'
  )

  const first: Electron.RenderProcessGoneDetails = {
    reason: 'crashed',
    exitCode: COMMIT_LIMIT_EXIT_CODE
  }
  gate.recordRecoveredDeath(first, 20_000)

  const second: Electron.RenderProcessGoneDetails = {
    reason: 'crashed',
    exitCode: COMMIT_LIMIT_EXIT_CODE
  }
  expect(gate.assess(second, 25_000)).toEqual({
    availableCommitMB: 62,
    sincePreviousOomMs: 5_000,
    commitReading: 'gone-time'
  })
})

it('ignores unrelated crashes, launch-failed, and non-Windows platforms', () => {
  const winGate = createLowCommitOomRecoveryGate(
    () => ({}),
    () => ({ systemMemorySwapFreeMB: 62 }),
    'win32'
  )
  winGate.recordRecoveredDeath({ reason: 'oom', exitCode: -536870904 }, 10_000)

  expect(
    winGate.assess({ reason: 'crashed', exitCode: ACCESS_VIOLATION_EXIT_CODE }, 15_000)
  ).toBeNull()
  expect(
    winGate.assess({ reason: 'launch-failed', exitCode: COMMIT_LIMIT_EXIT_CODE }, 15_000)
  ).toBeNull()

  const macGate = createLowCommitOomRecoveryGate(
    () => ({}),
    () => ({ systemMemorySwapFreeMB: 62 }),
    'darwin'
  )
  macGate.recordRecoveredDeath({ reason: 'oom', exitCode: 9 }, 10_000)
  expect(macGate.assess({ reason: 'oom', exitCode: 9 }, 15_000)).toBeNull()
})
