import type { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyWorkerGitEnvRecipe } from '../../../worker-thread-child-process/worker-thread-git-env'
import { createWorkerThreadChildProcessTestEntry } from '../../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import {
  applyGitEnvRecipe,
  baseGitProcessEnv,
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  promptGuardShellEnv
} from './git-process-env'

describe('worker-composed Git env recipe', () => {
  let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
  const workers: Worker[] = []

  beforeAll(async () => {
    entry = await createWorkerThreadChildProcessTestEntry()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    delete process.env.ORCA_SHARE_ENV_TEST_MUTATION
    await Promise.all(workers.splice(0).map((worker) => worker.terminate()))
  })

  afterAll(async () => {
    await entry.dispose()
  })

  it('matches main-composed env for prompt guard, BatchMode SSH, locale pin, WSLENV, and optional locks', () => {
    const baseEnvs: NodeJS.ProcessEnv[] = [
      { PATH: '/usr/bin', LANG: 'fr_FR.UTF-8' },
      {
        PATH: '/usr/bin',
        WSLENV: 'EXISTING/u',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'safe.directory',
        GIT_CONFIG_VALUE_0: '*'
      },
      {
        PATH: 'C:\\Windows\\System32',
        c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'inherited-sshd-fds',
        C28FC6F98A2C44ABBBD89D6A3037D0D9_posix_fd_state: 'mixed-case-fds'
      },
      { PATH: '/usr/bin', GIT_CONFIG_COUNT: undefined },
      Object.assign(Object.create({ GIT_ASKPASS: '/proto/askpass', SSH_ASKPASS: '/proto/ssh' }), {
        PATH: '/usr/bin'
      })
    ]
    for (const baseEnv of baseEnvs) {
      for (const platform of ['linux', 'darwin', 'win32'] as const) {
        const expectedFull = gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(baseEnv, platform))
        expect(
          applyGitEnvRecipe(
            { nonInteractive: true, optionalLocksDisabled: true },
            baseEnv,
            platform
          )
        ).toEqual(expectedFull)
        expect(
          applyWorkerGitEnvRecipe(
            { nonInteractive: true, optionalLocksDisabled: true },
            baseEnv,
            platform
          )
        ).toEqual(expectedFull)

        const expectedNonInteractive = nonInteractiveGitEnv(baseEnv, platform)
        expect(applyGitEnvRecipe({ nonInteractive: true }, baseEnv, platform)).toEqual(
          expectedNonInteractive
        )
        expect(applyWorkerGitEnvRecipe({ nonInteractive: true }, baseEnv, platform)).toEqual(
          expectedNonInteractive
        )

        const expectedBase = baseGitProcessEnv(baseEnv, platform)
        expect(applyGitEnvRecipe({ untranslatedOutput: true }, baseEnv, platform)).toEqual(
          expectedBase
        )
        expect(applyWorkerGitEnvRecipe({ untranslatedOutput: true }, baseEnv, platform)).toEqual(
          expectedBase
        )
      }
    }

    const withFdState: NodeJS.ProcessEnv = {
      PATH: 'C:\\Windows\\System32',
      c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: 'inherited-sshd-fds'
    }
    expect(
      'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE' in
        applyGitEnvRecipe({ nonInteractive: true }, withFdState, 'win32')
    ).toBe(false)
    expect(
      'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE' in
        applyWorkerGitEnvRecipe({ nonInteractive: true }, withFdState, 'win32')
    ).toBe(false)
    expect(
      applyGitEnvRecipe({ nonInteractive: true }, withFdState, 'linux')[
        'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE'
      ]
    ).toBe('inherited-sshd-fds')
    expect(
      'c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE' in promptGuardShellEnv(withFdState, 'win32')
    ).toBe(false)
    expect(
      promptGuardShellEnv(withFdState, 'linux')['c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE']
    ).toBe('inherited-sshd-fds')

    // Preserves caller askpass and SSH overrides on the security boundary.
    const withOverrides: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      GIT_SSH_COMMAND: 'ssh -i /custom/key',
      GIT_ASKPASS: '/custom/askpass'
    }
    const composed = applyWorkerGitEnvRecipe({ nonInteractive: true }, withOverrides, 'linux')
    expect(composed.GIT_SSH_COMMAND).toBe('ssh -i /custom/key')
    expect(composed.GIT_ASKPASS).toBe('/custom/askpass')
    expect(composed.GIT_TERMINAL_PROMPT).toBe('0')
    expect(composed.GCM_INTERACTIVE).toBe('never')
    expect(composed.LANGUAGE).toBe('en')
    expect(composed.LC_ALL).toBe('en_US.UTF-8')
    expect(composed.LANG).toBe('en_US.UTF-8')
  })
})
