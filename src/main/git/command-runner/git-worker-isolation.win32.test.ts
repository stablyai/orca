import { runProcess } from '@orca/process-host'
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it.skipIf(process.platform !== 'win32')(
  'returns complete Git output from an isolated worker while Electron launches agents',
  async () => {
    const electron: unknown = createRequire(__filename)('electron')
    if (typeof electron !== 'string') {
      throw new Error('expected the Electron executable path')
    }
    const directory = await mkdtemp(join(tmpdir(), 'orca-git-isolation-'))
    try {
      await build({
        absWorkingDir: __dirname,
        entryPoints: {
          'git-isolation': './git-worker-isolation.test-fixture.ts',
          'worker-thread-child-process-entry':
            '../../worker-thread-child-process/worker-thread-child-process-entry.ts'
        },
        outdir: directory,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        external: ['electron'],
        logLevel: 'silent'
      })
      const {
        ELECTRON_RUN_AS_NODE: _runAsNode,
        ORCA_CHILD_PROCESS_WORKER_DISABLED: _workerDisabled,
        ...env
      } = process.env
      const result = await runProcess({
        program: electron,
        args: [join(directory, 'git-isolation.js'), process.execPath, directory],
        env: { ...env, ORCA_BACKGROUND_LAUNCH: '1' },
        timeoutMs: 20_000
      })
      if (process.env.ORCA_MEASURE_WINDOWS_GIT_STARTUP === '1') {
        console.info(result.stdout.trim())
      }
      expect(result.code, result.stderr || result.stdout).toBe(0)
      expect(result.stdout).toMatch(/Git EOF observed with all six agents alive/)
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 })
    }
  }
)
