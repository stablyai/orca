import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { throwIfWslStopTripped } from '../../../wsl/filesystem/wsl-stop-tripwire-scope'
import { withGitAdmission } from '../git-spawn'
import {
  runAdmittedWslGit,
  setBackgroundWslGitGate,
  setLocalGitRuntimeRouter,
  WslGitSkippedError
} from './local-git-runtime-route'

const options = { cwd: 'C:\\repo', wslDistro: 'Ubuntu', admissionTier: 'background' as const }
let stopped = false

beforeEach(() => {
  stopped = false
  setLocalGitRuntimeRouter(() => 'Ubuntu')
  setBackgroundWslGitGate({ isRunning: async () => true, mayHaveStoppedSince: () => stopped })
})
afterEach(() => {
  setLocalGitRuntimeRouter(null)
  setBackgroundWslGitGate(null)
})

it('spawns no queued background Git once its distro may have stopped', async () => {
  const spawned = vi.fn()
  const run = runAdmittedWslGit(options, async () => {
    stopped = true
    // The runner's own check, once the queue let the call through.
    throwIfWslStopTripped()
    spawned()
  })
  await expect(run).rejects.toBeInstanceOf(WslGitSkippedError)

  const child = withGitAdmission(['status'], options, spawned)
  await expect(child).rejects.toBeInstanceOf(WslGitSkippedError)
  expect(spawned).not.toHaveBeenCalled()
})
