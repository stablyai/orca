import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { getBrowserWorktreeSelector } from './workspace-selector'
import { BROWSER_TAB_HANDLERS } from '../browser/browser-tab'
import { resolveCallerDistroPathSelector } from './wsl-caller-path-selector'

function clientWith(paths: {
  worktrees: { path: string; taskFolderRoot?: string }[]
  folders?: string[]
}): RuntimeClient {
  const call = vi.fn(async (method: string) => {
    if (method === 'worktree.list') {
      return {
        result: {
          worktrees: paths.worktrees,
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
      worktrees: [{ path: '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj' }],
      folders: ['\\\\wsl.localhost\\Ubuntu\\home\\u\\folder']
    })

    await expect(
      resolveCallerDistroPathSelector('path:/home/u/proj', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\proj')
    await expect(
      resolveCallerDistroPathSelector('path:/home/u/folder', 'C:\\Users\\u', client)
    ).resolves.toBe('path:\\\\wsl.localhost\\Ubuntu\\home\\u\\folder')
  })

  it('resolves a Task Folder root in the caller distro and refuses conflicting stored paths', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
    const cwd = 'C:\\Users\\u'
    const root = '\\\\wsl.localhost\\Ubuntu\\tasks\\fix-login'
    const worktrees = [
      { path: `${root}\\web`, taskFolderRoot: root },
      { path: '\\\\wsl.localhost\\Debian\\tasks\\fix-login' }
    ]
    const client = clientWith({ worktrees })
    await expect(
      resolveCallerDistroPathSelector('path:/tasks/fix-login', cwd, client)
    ).resolves.toBe(`path:${root}`)
    await expect(resolveCallerDistroPathSelector('/tasks/fix-login', cwd, client)).resolves.toBe(
      `path:${root}`
    )
    await expect(
      resolveCallerDistroPathSelector('path:/tasks/fix-login/web', cwd, client)
    ).resolves.toBe(`path:${root}\\web`)
    const conflict = clientWith({ worktrees, folders: ['\\\\wsl$\\Ubuntu\\tasks\\fix-login'] })
    await expect(
      resolveCallerDistroPathSelector('path:/tasks/fix-login', cwd, conflict)
    ).rejects.toMatchObject({
      code: 'selector_ambiguous'
    })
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
    const client = clientWith({ worktrees: [{ path: 'C:\\on-screen' }] })
    const moved = '\\\\wsl.localhost\\Ubuntu\\home\\u\\moved'
    await expect(getBrowserWorktreeSelector(new Map(), moved, client)).rejects.toThrow(
      'Pass --worktree'
    )
    await expect(getBrowserWorktreeSelector(new Map(), 'D:\\other', client)).resolves.toBe(
      undefined
    )
    // The floating terminal has no workspace: it keeps acting on the one on screen.
    vi.stubEnv('ORCA_WORKTREE_ID', 'global-floating-terminal')
    await expect(getBrowserWorktreeSelector(new Map(), moved, client)).resolves.toBe(undefined)
  } finally {
    vi.unstubAllEnvs()
  }
})

// Else a page for a moved project opens in the project of the terminal that ran the command.
it('sends the unlisted distro folder along with the workspace of the terminal', async () => {
  vi.stubEnv('ORCA_WORKTREE_ID', 'x::C:\\work\\x')
  vi.stubEnv('ORCA_CLI_WSL_DISTRO', '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const app = '\\\\wsl.localhost\\Ubuntu\\home\\u\\app'
    const call = vi.fn(async (method: string) => ({
      result:
        method === 'worktree.list'
          ? {
              worktrees: [
                { id: 'x::C:\\work\\x', path: 'C:\\work\\x' },
                { id: `y::${app}`, path: app }
              ]
            }
          : method === 'folderWorkspace.list'
            ? { folderWorkspaces: [] }
            : { browserPageId: 'p' }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call and reads isRemote.
    const client = { call, isRemote: false } as unknown as RuntimeClient
    const sent = async (cwd: string, flags: [string, string][] = []) => {
      await BROWSER_TAB_HANDLERS['tab create']({
        flags: new Map<string, string | boolean>([['on-this-device', true], ...flags]),
        client,
        cwd,
        json: true
      })
      return call.mock.lastCall
    }
    const moved = '\\\\wsl.localhost\\Ubuntu\\home\\u\\moved'
    const params = (worktree: string | undefined, wslFolder?: string) => [
      'browser.tabCreate',
      expect.objectContaining({ worktree, placement: { kind: 'thisDevice', wslFolder } }),
      expect.anything()
    ]
    expect(await sent(moved)).toEqual(params('id:x::C:\\work\\x', moved))
    expect(await sent(app)).toEqual(params(`id:y::${app}`))
    expect(await sent(moved, [['worktree', `id:y::${app}`]])).toEqual(params(`id:y::${app}`))
    // A script outside Orca must not reach the workspace on screen; the floating terminal may.
    vi.stubEnv('ORCA_WORKTREE_ID', '')
    vi.stubEnv('ORCA_WORKSPACE_ID', '')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    await expect(sent('C:\\tools')).rejects.toThrow('Pass --worktree')
    vi.stubEnv('ORCA_WORKTREE_ID', 'global-floating-terminal')
    expect(await sent('C:\\tools')).toEqual(params(undefined))
  } finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
})
