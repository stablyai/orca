import type * as FsPromises from 'node:fs/promises'
import type * as NodePath from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as CommandTarget from './runtime-git-command-target'

vi.mock('node:path', async (importOriginal) => {
  const { win32 } = await importOriginal<typeof NodePath>()
  return { ...win32, default: win32 }
})
// WSL 2.7 refuses every Windows access to a drive mount over UNC.
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  access: async (path: string) => {
    if (path !== String.raw`C:\proj\libs\x\.git`) {
      throw Object.assign(new Error(`EPERM: operation not permitted, access '${path}'`), {
        code: 'EPERM'
      })
    }
  }
}))
vi.mock('./runtime-git-command-target', async (importOriginal) => ({
  ...(await importOriginal<typeof CommandTarget>()),
  requireRuntimeGitProvider: () => ({
    getSubmoduleStatus: async (root: string, path: string) => ({
      entries: [{ path: `${root}|${path}` }],
      conflictOperation: 'unknown'
    })
  })
}))
vi.mock('./runtime-wsl-background-read-gate', () => ({
  assertRuntimeReadWslDistroRunning: async () => {}
}))

import { RuntimeGitStatusCommands } from './runtime-git-status-commands'

const platform = process.platform
beforeEach(() => Object.defineProperty(process, 'platform', { value: 'win32' }))
afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

it('reads an inner repo of a WSL project kept on a Windows drive', async () => {
  const path = String.raw`\\wsl.localhost\Ubuntu\mnt\c\proj`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read uses only these members.
  const commands = new RuntimeGitStatusCommands({
    resolveRuntimeGitTarget: async () => ({ worktree: { path }, executionHostId: 'local' }),
    authorizePath: async (target: string) => target
  } as never)
  const status = await commands.getRuntimeGitSubmoduleStatus('w', 'libs/x', 'unstaged', {})
  expect(status.entries).toEqual([{ path: String.raw`${path}|libs\x` }])
})
