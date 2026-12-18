import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { clearWslHomeCache, rememberWslHome } from '../../wsl/discovery/wsl-home-cache'
import {
  isWorkspaceTooBroadForChatPreTrust,
  shouldPreTrustSessionWorkspace
} from './execution-host-workspace-trust'

const WSL_DISTRO = 'Ubuntu'
const WSL_GUEST_HOME = `\\\\wsl$\\${WSL_DISTRO}\\home\\user`

describe('isWorkspaceTooBroadForChatPreTrust', () => {
  const previousHome = process.env.HOME

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = previousHome
    }
    clearWslHomeCache()
  })

  it('blocks the home, its ancestors and the filesystem root, but not a project inside', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-chat-pretrust-'))
    process.env.HOME = home
    try {
      expect(await isWorkspaceTooBroadForChatPreTrust(home, null)).toBe(true)
      expect(await isWorkspaceTooBroadForChatPreTrust(dirname(home), null)).toBe(true)
      expect(await isWorkspaceTooBroadForChatPreTrust('/', null)).toBe(true)
      expect(await isWorkspaceTooBroadForChatPreTrust(join(home, 'project'), null)).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('fails closed when the WSL guest home is unknown', async () => {
    expect(await isWorkspaceTooBroadForChatPreTrust(`${WSL_GUEST_HOME}\\project`, WSL_DISTRO)).toBe(
      true
    )
  })

  it('blocks a workspace at the WSL guest home but not one below it', async () => {
    rememberWslHome(WSL_DISTRO, WSL_GUEST_HOME)
    expect(await isWorkspaceTooBroadForChatPreTrust(WSL_GUEST_HOME, WSL_DISTRO)).toBe(true)
    expect(await isWorkspaceTooBroadForChatPreTrust(`${WSL_GUEST_HOME}\\project`, WSL_DISTRO)).toBe(
      false
    )
  })
})

describe('shouldPreTrustSessionWorkspace', () => {
  const previousHome = process.env.HOME

  afterEach(() => {
    if (previousHome === undefined) {
      delete process.env.HOME
    } else {
      process.env.HOME = previousHome
    }
  })

  it('pre-trusts an ordinary folder workspace but not one at the home', async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-chat-pretrust-'))
    process.env.HOME = home
    const decision = (folderPath: string | undefined) =>
      shouldPreTrustSessionWorkspace({
        location: { workspaceId: 'folder:workspace-1', wslDistro: null },
        globalEnabled: true,
        repoDecision: undefined,
        resolveFolderPath: () => folderPath
      })
    try {
      expect(await decision(join(home, 'project'))).toBe(true)
      expect(await decision(home)).toBe(false)
      expect(await decision('/')).toBe(false)
      expect(await decision(undefined)).toBe(false)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('honors the global switch and per-repo opt-out', async () => {
    expect(
      await shouldPreTrustSessionWorkspace({
        location: { workspaceId: 'folder:workspace-1', wslDistro: null },
        globalEnabled: false,
        repoDecision: undefined,
        resolveFolderPath: () => '/somewhere/ordinary'
      })
    ).toBe(false)
    expect(
      await shouldPreTrustSessionWorkspace({
        location: { workspaceId: 'worktree:repo/wt', wslDistro: null },
        globalEnabled: true,
        repoDecision: 'agent-asks',
        resolveFolderPath: () => '/somewhere/ordinary'
      })
    ).toBe(false)
  })

  it('fails closed for a WSL chat whose guest home is unknown', async () => {
    expect(
      await shouldPreTrustSessionWorkspace({
        location: {
          workspaceId: `folder:${WSL_GUEST_HOME}\\project`,
          wslDistro: WSL_DISTRO
        },
        globalEnabled: true,
        repoDecision: undefined,
        resolveFolderPath: () => `${WSL_GUEST_HOME}\\project`
      })
    ).toBe(false)
  })
})
