import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { resolveCallerDistroPathSelector } from './wsl-caller-path-selector'

type WorktreeEntry = string | { path: string; taskFolderRoot?: string }

function clientWith(paths: { worktrees: WorktreeEntry[]; folders?: string[] }): RuntimeClient {
  const call = vi.fn(async (method: string) => {
    if (method === 'worktree.list') {
      return {
        result: {
          worktrees: paths.worktrees.map((entry) =>
            typeof entry === 'string' ? { path: entry } : entry
          ),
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

  it('matches a Linux selector to a git-anchored Task Folder root on the caller distro', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
    const client = clientWith({
      worktrees: [
        {
          path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\tasks\\fix-login\\web',
          taskFolderRoot: '\\\\wsl.localhost\\Ubuntu\\home\\u\\tasks\\fix-login'
        }
      ]
    })

    await expect(
      resolveCallerDistroPathSelector('path:/home/u/tasks/fix-login', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\tasks\\fix-login')
    await expect(
      resolveCallerDistroPathSelector('path:/home/u/tasks/fix-login/web', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\tasks\\fix-login\\web')
  })
})
