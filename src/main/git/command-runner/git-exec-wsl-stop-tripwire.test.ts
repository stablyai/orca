// QA (branch picker, `wsl -t` right after Switch branch): a Git exec the branch read started after
// the stop rebooted the distro. Each exec checks the read's stop tripwire right before it spawns.
import type { ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as GitSubprocessAdmission from './admission/git-subprocess-admission'

const fake = vi.hoisted(() => ({
  spawns: 0,
  envProbes: 0,
  envSettled: true,
  releases: 0,
  onAdmission: (): void => {}
}))

vi.mock('./host-routing/wsl-git-read-environment', () => ({
  isWslGitReadEnvironmentSettled: () => fake.envSettled,
  getWslGitReadEnvironment: async () => {
    fake.envProbes += 1
    return null
  },
  peekWslGitReadEnvironment: () => ({ gitPath: '/usr/bin/git', home: '/h', path: '/usr/bin' }),
  invalidateWslGitReadEnvironment: () => {}
}))
// Only the queue is faked: releasing a grant after its child (releaseGitAdmissionAfter) is real.
vi.mock('./admission/git-subprocess-admission', async (importOriginal) => ({
  ...(await importOriginal<typeof GitSubprocessAdmission>()),
  acquireGitAdmission: async () => {
    fake.onAdmission()
    return {
      queueWaitMs: 0,
      release: () => {
        fake.releases += 1
      }
    }
  }
}))
vi.mock('./process-capture/exec-file-capture', () => ({
  execFileCapture: async (
    _command: string,
    _argv: string[],
    options: { onChildTerminated?: () => void }
  ) => {
    fake.spawns += 1
    options.onChildTerminated?.()
    return { stdout: 'main\n', stderr: '' }
  }
}))
vi.mock('./git-stream-child-spawn', () => ({
  spawnGitStreamChild: () => {
    fake.spawns += 1
    throw new Error('spawned')
  },
  attachGitStreamChildTermination: () => {}
}))

import { noteWslDistroMayHaveStopped } from '../../wsl/discovery/wsl-background-distro-gate'
import { runAsWslUserAct } from '../../wsl/discovery/wsl-user-act-scope'
import { wslStopTripwireForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { withWslStopTripwire } from '../../wsl/filesystem/wsl-stop-tripwire-scope'
import { gitExecFileAsync } from './git-exec-file'
import { gitExecFileAsyncBuffer } from './git-exec-file-buffer'
import { gitStreamStdout } from './git-stream-stdout'
import { withGitAdmission } from './git-spawn'

const platform = process.platform
// The gate's notes are module-wide: each test stops its own distro.
let distroId = 0
let distro = ''
let cwd = ''

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  distro = `GitStop${++distroId}`
  vi.stubEnv('ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST', distro.toLowerCase())
  cwd = `\\\\wsl.localhost\\${distro}\\home\\me\\repo`
  fake.spawns = 0
  fake.envProbes = 0
  fake.envSettled = true
  fake.releases = 0
  fake.onAdmission = () => {}
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
})

/** Runs `exec` as the branch read does: inside the tripwire of the project's path. */
function inRead<T>(exec: () => Promise<T>): Promise<T> {
  return withWslStopTripwire(wslStopTripwireForPath(cwd), exec)
}

const execHead = () => gitExecFileAsync(['rev-parse', 'HEAD'], { cwd })
const runners: Record<string, () => Promise<unknown>> = {
  gitExecFileAsync: execHead,
  gitExecFileAsyncBuffer: () => gitExecFileAsyncBuffer(['cat-file', 'blob', 'HEAD:a'], { cwd }),
  gitStreamStdout: () => gitStreamStdout(['for-each-ref'], { cwd, onStdout: () => {} })
}

it.each(Object.entries(runners))(
  '%s spawns nothing once the distro may have stopped while it queued',
  async (_name, run) => {
    fake.onAdmission = () => noteWslDistroMayHaveStopped(distro)
    await expect(inRead(run)).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
    expect(fake.spawns).toBe(0)
    // No child will exit to free the admission slot, so the refusal frees it.
    expect(fake.releases).toBe(1)
  }
)

it('a spawned Git process starts nothing once the distro may have stopped while it queued', async () => {
  fake.onAdmission = () => noteWslDistroMayHaveStopped(distro)
  const spawnChild = vi.fn<() => ChildProcess>()
  await expect(
    inRead(() => withGitAdmission(['status'], { cwd }, spawnChild))
  ).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(spawnChild).not.toHaveBeenCalled()
})

it('starts neither the Git environment probe nor Git after a stop the read already heard', async () => {
  fake.envSettled = false
  await expect(
    inRead(async () => {
      noteWslDistroMayHaveStopped(distro)
      return gitExecFileAsync(['rev-parse', 'HEAD'], { cwd })
    })
  ).rejects.toMatchObject({ code: 'WSL_DISTRO_STOPPED' })
  expect(fake.envProbes).toBe(0)
  expect(fake.spawns).toBe(0)
})

it('tells a refused background read nothing about retrying to start the distro', async () => {
  fake.onAdmission = () => noteWslDistroMayHaveStopped(distro)
  await expect(inRead(execHead)).rejects.toThrow(
    `WSL distro '${distro}' is not running. Open a terminal in it to start it.`
  )
})

it("runs a user act's Git even after a stop: the act may start the distro", async () => {
  fake.onAdmission = () => noteWslDistroMayHaveStopped(distro)
  await runAsWslUserAct(distro, () => inRead(execHead))
  expect(fake.spawns).toBe(1)
})

it('runs Git while the distro keeps running', async () => {
  const result = await inRead(execHead)
  expect(result.stdout).toBe('main\n')
  expect(fake.spawns).toBe(1)
})
