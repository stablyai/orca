import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return { ...fs, rename: vi.fn(fs.rename) }
})

import { GAJAE_CODE_SHARED_TOOLS } from './gajae-code-session-tool-env'

let dir: string
const platform = process.platform

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gjc-session-tool-'))
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
})

afterEach(async () => {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  vi.mocked(rename).mockClear()
  await rm(dir, { recursive: true, force: true })
})

it('retries a transient Windows EPERM when publishing a session tool file', async () => {
  vi.mocked(rename).mockImplementationOnce(async () => {
    throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
  })
  const home = join(dir, 'agent')
  const publish = await GAJAE_CODE_SHARED_TOOLS.publishSessionEnv({
    env: { GJC_CODING_AGENT_DIR: home },
    providerSessionId: 'session-1',
    values: { ORCA_AGENT_SESSION_ID: 'chat-1' },
    live: () => true,
    mustReach: false
  })
  const file = join(home, 'orca-sessions', 'session-1.json')
  expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({
    ORCA_AGENT_SESSION_ID: 'chat-1'
  })
  expect(await readdir(join(home, 'orca-sessions'))).toEqual(['session-1.json'])
  // The file's lock renames too.
  expect(vi.mocked(rename).mock.calls.filter(([, to]) => to === file)).toHaveLength(2)

  await publish()
  expect(await readdir(join(home, 'orca-sessions'))).toEqual([])
})
it('leaves no staged file behind when publishing fails for good', async () => {
  vi.mocked(rename).mockImplementationOnce(async () => {
    throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' })
  })
  const home = join(dir, 'agent')
  await expect(
    GAJAE_CODE_SHARED_TOOLS.publishSessionEnv({
      env: { GJC_CODING_AGENT_DIR: home },
      providerSessionId: 'session-1',
      values: { ORCA_AGENT_SESSION_ID: 'chat-1' },
      live: () => true,
      mustReach: false
    })
  ).rejects.toThrow('ENOSPC')
  expect(await readdir(join(home, 'orca-sessions'))).toEqual([])
})
