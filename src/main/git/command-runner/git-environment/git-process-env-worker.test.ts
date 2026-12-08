import { SHARE_ENV, Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { WorkerThreadChildProcessHost } from '../../../worker-thread-child-process/worker-thread-child-process'
import { applyWorkerGitEnvRecipe } from '../../../worker-thread-child-process/worker-thread-git-env'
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

        const expectedUntranslated = untranslatedGitOutputEnv(baseEnv)
        expect(applyGitEnvRecipe({ untranslatedOutput: true }, baseEnv, platform)).toEqual(
          expectedUntranslated
        )
        expect(applyWorkerGitEnvRecipe({ untranslatedOutput: true }, baseEnv, platform)).toEqual(
          expectedUntranslated
        )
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

  it('preserves optionalLocksDisabled on network Git commands and WSL command resolution', async () => {
    const execCapture = await import('../process-capture/exec-file-capture')
    const captureSpy = vi
      .spyOn(execCapture, 'execFileCapture')
      .mockResolvedValue({ stdout: '', stderr: '' })
    const { gitExecFileAsync } = await import('../git-exec-file')

    await gitExecFileAsync(['ls-remote', 'origin'], {
      cwd: process.cwd(),
      optionalLocksDisabled: true
    })
    const lsRemoteCall = captureSpy.mock.calls.find((call) => call[1].includes('ls-remote'))
    expect(lsRemoteCall?.[2]?.env?.GIT_OPTIONAL_LOCKS).toBe('0')

    const resolution = await import('../host-routing/git-command-resolution')
    const resolveSpy = vi.spyOn(resolution, 'resolveGitCommand').mockReturnValue({
      binary: 'wsl.exe',
      args: ['-d', 'Ubuntu', '--', 'git', 'status'],
      cwd: process.cwd(),
      wsl: { distro: 'Ubuntu', linuxPath: '/repo' },
      wslMode: 'login-shell'
    })
    const streamSpawn = await import('../git-stream-child-spawn')
    const { EventEmitter } = await import('node:events')
    const fakeChild = Object.assign(new EventEmitter(), {
      pid: 123,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => true
    })
    vi.spyOn(streamSpawn, 'spawnGitStreamChild').mockImplementation(() => {
      queueMicrotask(() => fakeChild.emit('close', 0, null))
      return {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- minimal stand-in for close event
        child: fakeChild as never,
        ownedGroupChild: null,
        ownedWorkerGroupChild: null
      }
    })
    const { gitStreamStdout } = await import('../git-stream-stdout')
    await gitStreamStdout(['status'], {
      cwd: process.cwd(),
      wslDistro: 'Ubuntu',
      optionalLocksDisabled: true,
      onStdout: () => {}
    })
    expect(resolveSpy).toHaveBeenCalled()
    expect(resolveSpy.mock.calls[0]?.[1]?.env?.GIT_OPTIONAL_LOCKS).toBe('0')

    // UNC-routed WSL cwd with wslDistro omitted must also forward GIT_OPTIONAL_LOCKS=0.
    resolveSpy.mockClear()
    await gitStreamStdout(['status'], {
      cwd: '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo',
      optionalLocksDisabled: true,
      onStdout: () => {}
    })
    expect(resolveSpy).toHaveBeenCalled()
    expect(resolveSpy.mock.calls[0]?.[1]?.env?.GIT_OPTIONAL_LOCKS).toBe('0')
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
