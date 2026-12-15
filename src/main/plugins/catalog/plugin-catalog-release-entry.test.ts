import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as processHost from '@orca/process-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pluginCatalogReleaseForHead } from './plugin-catalog-release-entry'

vi.mock('@orca/process-host', async (importOriginal) => {
  const actual = await importOriginal<typeof processHost>()
  return { ...actual, runProcess: vi.fn(actual.runProcess) }
})

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-release-entry-'))
  vi.stubEnv('GIT_CEILING_DIRECTORIES', tmpdir())
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.mocked(processHost.runProcess).mockRestore()
  await rm(dir, { recursive: true, force: true })
})

it('reports a folder outside any repository as not in a Git repository', async () => {
  expect(await pluginCatalogReleaseForHead(dir)).toEqual({
    note: 'no catalog release entry: the plugin is not in a Git repository'
  })
})

it('reports a Git spawn failure instead of claiming there is no repository', async () => {
  vi.mocked(processHost.runProcess).mockRejectedValue(new Error('spawn git EPERM'))
  expect(await pluginCatalogReleaseForHead(dir)).toEqual({
    note: 'no catalog release entry: git rev-parse failed: spawn git EPERM',
    gitError: 'git rev-parse failed: spawn git EPERM'
  })
})

it('reports a timed-out HEAD read instead of asking for a commit', async () => {
  execFileSync('git', ['init', '--quiet', dir])
  // The module mock wraps the real runProcess; reuse it for every call but the HEAD read.
  const runProcess = vi.mocked(processHost.runProcess).getMockImplementation()
  if (!runProcess) {
    throw new Error('runProcess mock lost its real implementation')
  }
  vi.mocked(processHost.runProcess).mockImplementation((spec) =>
    spec.args?.includes('HEAD^{commit}')
      ? Promise.resolve({ code: null, signal: 'SIGTERM', stdout: '', stderr: '', timedOut: true })
      : runProcess(spec)
  )
  expect(await pluginCatalogReleaseForHead(dir)).toEqual({
    note: 'no catalog release entry: git rev-parse failed: timed out',
    gitError: 'git rev-parse failed: timed out'
  })
})
