import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ghExecFileAsync } from './gh-exec-file'
import * as worker from '../../../worker-thread-child-process/worker-thread-child-process'
import { findRunnableLocalCommand } from '../../../ipc/preflight/preflight-command-exec'

it('pins native gh even when PATH is empty and refuses a different CLI during detection', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'orca gh path-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  // The packaged worker entry isn't built in source tests. Use the real local spawn.
  const available = vi.spyOn(worker, 'canSpawnOnWorkerThread').mockReturnValue(false)
  onTestFinished(async () => {
    available.mockRestore()
    vi.unstubAllEnvs()
    await rm(profile, { recursive: true, force: true })
  })

  // Simulate a previously selected binary replaced by another working executable.
  // Node is available on every test host and its version banner is distinct from gh.
  await writeFile(join(profile, 'github-cli-path.json'), JSON.stringify(process.execPath))
  const result = await ghExecFileAsync(['--version'], {
    cwd: profile,
    env: { ...process.env, PATH: '' }
  })
  expect(result.stdout.trim()).toBe(process.version)
  expect(await findRunnableLocalCommand('gh')).toEqual({
    status: 'exec_failed',
    binary: process.execPath
  })
})
