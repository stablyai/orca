import type { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { applyWorkerGitEnvRecipe } from '../../../worker-thread-child-process/worker-thread-git-env'
import { createWorkerThreadChildProcessTestEntry } from '../../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import {
  applyGitEnvRecipe,
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  baseGitProcessEnv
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
      { PATH: '/usr/bin', GIT_CONFIG_COUNT: undefined },
      // Win32-OpenSSH sshd stamps this on its session child; a nested ssh transport misreads it (#82030).
      {
        PATH: '/usr/bin',
        c28fc6f98a2c44abbbd89d6a3037d0d9_POSIX_FD_STATE: '0:1',
        my_posix_fd_state: '2:3'
      },
      Object.assign(Object.create({ GIT_ASKPASS: '/proto/askpass', SSH_ASKPASS: '/proto/ssh' }), {
        PATH: '/usr/bin'
      })
    ]
    for (const baseEnv of baseEnvs) {
      for (const platform of ['linux', 'darwin', 'win32'] as const) {
        const expectedFull = gitOptionalLocksDisabledEnv(
          nonInteractiveGitEnv(baseEnv, platform),
          platform
        )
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

        // The OpenSSH fd-state hand-off is only meaningful to sshd's own child; on Windows
        // every Git child must go without it, elsewhere it stays untouched (#82030).
        for (const key of Object.keys(baseEnv).filter((k) => /_POSIX_FD_STATE$/i.test(k))) {
          if (platform === 'win32') {
            expect(expectedFull).not.toHaveProperty(key)
            expect(expectedBase).not.toHaveProperty(key)
          } else {
            expect(expectedFull[key]).toBe(baseEnv[key])
            expect(expectedBase[key]).toBe(baseEnv[key])
          }
        }
      }
    }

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
