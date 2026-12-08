import { SHARE_ENV, Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { WorkerThreadChildProcessHost } from '../../../worker-thread-child-process/worker-thread-child-process'
import { createWorkerThreadChildProcessTestEntry } from '../../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import {
  applyGitEnvRecipe,
  gitOptionalLocksDisabledEnv,
  nonInteractiveGitEnv,
  untranslatedGitOutputEnv
} from './git-process-env'

describe('worker-composed Git env recipe', () => {
  let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
  const workers: Worker[] = []

  beforeAll(async () => {
    entry = await createWorkerThreadChildProcessTestEntry()
  })

  afterEach(async () => {
    delete process.env.ORCA_SHARE_ENV_TEST_MUTATION
    await Promise.all(workers.splice(0).map((worker) => worker.terminate()))
  })

  afterAll(async () => {
    await entry.dispose()
  })

  it('matches main-composed env for prompt guard, BatchMode SSH, locale pin, and optional locks', () => {
    const baseEnv: NodeJS.ProcessEnv = { PATH: '/usr/bin', LANG: 'fr_FR.UTF-8' }
    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(
        applyGitEnvRecipe({ nonInteractive: true, optionalLocksDisabled: true }, baseEnv, platform)
      ).toEqual(gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(baseEnv, platform)))

      expect(applyGitEnvRecipe({ nonInteractive: true }, baseEnv, platform)).toEqual(
        nonInteractiveGitEnv(baseEnv, platform)
      )

      expect(applyGitEnvRecipe({ untranslatedOutput: true }, baseEnv, platform)).toEqual(
        untranslatedGitOutputEnv(baseEnv)
      )
    }

    // Preserves caller askpass and SSH overrides on the security boundary.
    const withOverrides: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      GIT_SSH_COMMAND: 'ssh -i /custom/key',
      GIT_ASKPASS: '/custom/askpass'
    }
    const composed = applyGitEnvRecipe({ nonInteractive: true }, withOverrides, 'linux')
    expect(composed.GIT_SSH_COMMAND).toBe('ssh -i /custom/key')
    expect(composed.GIT_ASKPASS).toBe('/custom/askpass')
    expect(composed.GIT_TERMINAL_PROMPT).toBe('0')
    expect(composed.GCM_INTERACTIVE).toBe('never')
    expect(composed.LANGUAGE).toBe('en')
    expect(composed.LC_ALL).toBe('en_US.UTF-8')
    expect(composed.LANG).toBe('en_US.UTF-8')
  })

  it('composes Git env on the SHARE_ENV worker and observes post-start main process.env writes', async () => {
    const host = new WorkerThreadChildProcessHost(() => {
      const worker = new Worker(entry.entryPath, { env: SHARE_ENV })
      workers.push(worker)
      return worker
    })
    expect(await host.whenReady()).toBe(true)

    // Mutate main's process.env AFTER the worker started (simulating PATH hydration).
    process.env.ORCA_SHARE_ENV_TEST_MUTATION = 'hydrated-after-start'
    const expected = gitOptionalLocksDisabledEnv(nonInteractiveGitEnv(process.env))

    const child = host.spawn({
      program: process.execPath,
      args: [
        '-e',
        'process.stdout.write(JSON.stringify({' +
          'GIT_OPTIONAL_LOCKS: process.env.GIT_OPTIONAL_LOCKS,' +
          'GIT_TERMINAL_PROMPT: process.env.GIT_TERMINAL_PROMPT,' +
          'GCM_INTERACTIVE: process.env.GCM_INTERACTIVE,' +
          'GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND,' +
          'LC_ALL: process.env.LC_ALL,' +
          'ORCA_SHARE_ENV_TEST_MUTATION: process.env.ORCA_SHARE_ENV_TEST_MUTATION' +
          '}))'
      ],
      gitEnvRecipe: { nonInteractive: true, optionalLocksDisabled: true }
    })
    child.stdin.end()

    let stdout = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', (exitCode) => resolve(exitCode))
    })
    expect(code).toBe(0)

    const observed = JSON.parse(stdout) as Record<string, string | undefined>
    expect(observed).toEqual({
      GIT_OPTIONAL_LOCKS: expected.GIT_OPTIONAL_LOCKS,
      GIT_TERMINAL_PROMPT: expected.GIT_TERMINAL_PROMPT,
      GCM_INTERACTIVE: expected.GCM_INTERACTIVE,
      GIT_SSH_COMMAND: expected.GIT_SSH_COMMAND,
      LC_ALL: expected.LC_ALL,
      ORCA_SHARE_ENV_TEST_MUTATION: 'hydrated-after-start'
    })
  })
})
