import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { getBrowserWorktreeSelector, resolveWorktreeCreateCwdContext } from './workspace-selector'
import { BROWSER_TAB_HANDLERS } from '../browser/browser-tab'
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

// Else a closed home terminal takes the pages and worktrees of every terminal that leaves its project.
it("picks a terminal without a project only for that terminal's own commands", async () => {
  const home = resolve('/home/u')
  const cwd = join(home, 'Downloads')
  const project = `p::${join(home, 'p')}`
  let chatIn: string | undefined
  const call = vi.fn(async (method: string) => ({
    result: {
      worktrees: [{ id: project, path: join(home, 'p') }],
      folderWorkspaces: ['one', 'two'].map((id) => ({
        id,
        projectGroupId: 'thread-home-1',
        folderPath: home,
        standaloneTerminal: true,
        connectionId: null
      })),
      groups: [{ id: 'thread-home-1', parentPath: home, connectionId: null }],
      repos: [],
      location: method === 'orchestration.partyLocation' && { kind: 'chat', worktreeId: chatIn }
    }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: selection only calls client.call and reads isRemote.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  const picked = async () => [
    await getBrowserWorktreeSelector(new Map(), cwd, client),
    (await resolveWorktreeCreateCwdContext(cwd, client, false)).parentWorktree?.selector
  ]
  for (const name of ['ORCA_WORKSPACE_ID', 'ORCA_AGENT_SESSION_ID', 'ORCA_CLI_WSL_DISTRO']) {
    vi.stubEnv(name, '')
  }
  try {
    vi.stubEnv('ORCA_WORKTREE_ID', project)
    expect(await picked()).toEqual([`id:${project}`, undefined])
    vi.stubEnv('ORCA_WORKTREE_ID', 'folder:two')
    expect(await picked()).toEqual(['folder:two', 'folder:two'])
    // A chat's commands carry no workspace, only the chat.
    vi.stubEnv('ORCA_WORKTREE_ID', '')
    vi.stubEnv('ORCA_AGENT_SESSION_ID', 'CHAT')
    chatIn = 'folder:two'
    expect(await picked()).toEqual(['folder:two', 'folder:two'])
    chatIn = project
    expect(await picked()).toEqual([`id:${project}`, undefined])
  } finally {
    vi.unstubAllEnvs()
  }
})
