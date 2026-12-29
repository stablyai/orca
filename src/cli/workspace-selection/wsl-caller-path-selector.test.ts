import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { getBrowserWorktreeSelector } from './workspace-selector'
import { resolveCallerDistroPathSelector } from './wsl-caller-path-selector'

function clientWith(paths: { worktrees: string[]; folders?: string[] }): RuntimeClient {
  const call = vi.fn(async (method: string) => {
    if (method === 'worktree.list') {
      return {
        result: {
          worktrees: paths.worktrees.map((path) => ({ path })),
          totalCount: paths.worktrees.length,
          truncated: false
        }
      }
    }
    return {
      result: { folderWorkspaces: (paths.folders ?? []).map((folderPath) => ({ folderPath })) }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver only calls client.call and reads isRemote.
  return { call, isRemote: false } as unknown as RuntimeClient
}

describe('resolveCallerDistroPathSelector from a WSL shell on a drive path', () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.unstubAllEnvs()
  })

  it('matches a Linux selector to the caller distro worktree and folder workspace', async () => {
    // The bridge keeps WSL_DISTRO_NAME as ORCA_CLI_WSL_DISTRO when /mnt/c makes cwd a drive path.
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
    const client = clientWith({
      worktrees: ['\\\\wsl.localhost\\Ubuntu\\home\\u\\proj'],
      folders: ['\\\\wsl.localhost\\Ubuntu\\home\\u\\folder']
    })

    await expect(
      resolveCallerDistroPathSelector('path:/home/u/proj', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
    await expect(
      resolveCallerDistroPathSelector('path:/home/u/folder', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\folder')
  })
})

// Unset means the workspace on screen: `terminal send` or `click` would reach another project.
it("never leaves a Windows shell's unmatched distro folder to the workspace on screen", async () => {
  for (const name of [
    'ORCA_WORKTREE_ID',
    'ORCA_WORKSPACE_ID',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_CLI_WSL_DISTRO'
  ]) {
    vi.stubEnv(name, '')
  }
  try {
    const client = clientWith({ worktrees: ['C:\\on-screen'] })
    const moved = '\\\\wsl.localhost\\Ubuntu\\home\\u\\moved'
    await expect(getBrowserWorktreeSelector(new Map(), moved, client)).rejects.toThrow(
      'Pass --worktree'
    )
    await expect(getBrowserWorktreeSelector(new Map(), 'D:\\other', client)).resolves.toBe(
      undefined
    )
  } finally {
    vi.unstubAllEnvs()
  }
})
