// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotSkillProjectView } from '../../../../../shared/bots/bot-skill-projects'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { BotSkillsSection } from './BotSkillsSection'
import { reposOnBotHost } from './use-bot-skill-projects'

const { callBotRpcMock } = vi.hoisted(() => ({
  callBotRpcMock:
    vi.fn<
      (
        bot: { hostId: ExecutionHostId },
        method: string,
        params?: { repoIds?: readonly string[]; botId?: string }
      ) => Promise<{ projects: BotSkillProjectView[] }>
    >()
}))

vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  callBotRpc: (
    bot: { hostId: ExecutionHostId },
    method: string,
    params?: { repoIds?: readonly string[]; botId?: string }
  ) => callBotRpcMock(bot, method, params)
}))

function makeRepo(id: string, displayName: string, extra: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/srv/repos/${displayName}`,
    displayName,
    badgeColor: '#737373',
    addedAt: 1,
    ...extra
  }
}

function makeBot(extra: Partial<Omit<Bot, 'hostId'>> & { hostId?: ExecutionHostId } = {}): Bot {
  const { hostId = 'local', ...rest } = extra
  const base: Bot = {
    id: 'bot-1',
    name: 'Atlas',
    hostId: 'local',
    folder: 'atlas',
    folderWorkspaceId: 'fw-atlas',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...rest
  }
  return hostId === 'local' ? base : stampBotHost(hostId, base)
}

function renderSection(bot: Bot, onChange = vi.fn()) {
  const rendered = render(
    <TooltipProvider delayDuration={0}>
      <BotSkillsSection bot={bot} onChange={onChange} />
    </TooltipProvider>
  )
  return { ...rendered, onChange }
}

const originalResizeObserver = globalThis.ResizeObserver
const originalScrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  callBotRpcMock.mockReset()
  useAppStore.setState({ repos: [] })
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = originalResizeObserver
  Element.prototype.scrollIntoView = originalScrollIntoView
})

describe('reposOnBotHost', () => {
  it('keeps local and desktop SSH repos for a local bot, and only matching runtime repos for remote or WSL bots', () => {
    const localRepo = makeRepo('mac-1', 'my-repo')
    const desktopSsh = makeRepo('ssh-1', 'gpu-repo', { connectionId: 'gpu-box' })
    const linuxRepo = makeRepo('linux-1', 'my-repo', { executionHostId: 'runtime:linux-srv' })
    const linuxNestedSsh = makeRepo('linux-ssh', 'remote-ssh', {
      executionHostId: 'runtime:linux-srv',
      connectionId: 'inner-ssh'
    })
    const wslRepo = makeRepo('wsl-1', 'wsl-repo', { executionHostId: 'runtime:wsl%3AUbuntu' })
    const all = [localRepo, desktopSsh, linuxRepo, linuxNestedSsh, wslRepo]

    expect(reposOnBotHost(all, 'local').map((repo) => repo.id)).toEqual(['mac-1', 'ssh-1'])
    expect(reposOnBotHost(all, 'runtime:linux-srv').map((repo) => repo.id)).toEqual([
      'linux-1',
      'linux-ssh'
    ])
    expect(reposOnBotHost(all, 'runtime:wsl:Ubuntu').map((repo) => repo.id)).toEqual(['wsl-1'])
  })
})

describe('BotSkillsSection Link a project picker', () => {
  it('lists only projects on a paired server bot host and never offers foreign-host repos', async () => {
    const repos: Repo[] = [
      makeRepo('mac-my-repo', 'my-repo'),
      makeRepo('mac-only', 'mac-only'),
      makeRepo('linux-my-repo', 'my-repo', { executionHostId: 'runtime:linux-srv' }),
      makeRepo('linux-only', 'linux-only', { executionHostId: 'runtime:linux-srv' }),
      makeRepo('other-server', 'other-server', { executionHostId: 'runtime:other-srv' })
    ]
    useAppStore.setState({ repos })

    callBotRpcMock.mockImplementation(async (_bot, _method, params) => ({
      projects: (params?.repoIds ?? []).map((repoId) =>
        repoId === 'linux-my-repo'
          ? {
              repoId,
              name: 'my-repo',
              status: 'local',
              skillsDir: '/srv/repos/my-repo/.agents/skills',
              skills: [{ name: 'deploy', description: 'Deploy service' }]
            }
          : repoId === 'linux-only'
            ? {
                repoId,
                name: 'linux-only',
                status: 'local',
                skillsDir: null,
                skills: []
              }
            : { repoId, name: repoId, status: 'missing', skillsDir: null, skills: [] }
      )
    }))

    const bot = makeBot({ hostId: 'runtime:linux-srv', skillProjects: [] })
    const { onChange } = renderSection(bot)

    fireEvent.click(screen.getByRole('button', { name: 'Link a project' }))

    await waitFor(() => {
      expect(screen.getByText('1 skill')).toBeTruthy()
    })

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(screen.getAllByText('my-repo')).toHaveLength(1)
    expect(screen.queryByText('mac-only')).toBeNull()
    expect(screen.queryByText('other-server')).toBeNull()

    const pickerScanCalls = callBotRpcMock.mock.calls.filter(
      ([, , params]) => !params?.botId && (params?.repoIds?.length ?? 0) > 0
    )
    expect(pickerScanCalls.at(-1)?.[0]).toEqual({ hostId: 'runtime:linux-srv' })
    expect(pickerScanCalls.at(-1)?.[2]?.repoIds).toEqual(['linux-my-repo', 'linux-only'])

    fireEvent.click(options[0]!)
    expect(onChange).toHaveBeenCalledWith(['linux-my-repo'])
  })

  it('lists local and desktop SSH repos for a local bot while excluding paired runtime and WSL repos', async () => {
    const repos: Repo[] = [
      makeRepo('local-1', 'local-repo'),
      makeRepo('ssh-1', 'gpu-repo', { connectionId: 'gpu-box' }),
      makeRepo('linux-1', 'linux-repo', { executionHostId: 'runtime:linux-srv' }),
      makeRepo('wsl-1', 'wsl-repo', { executionHostId: 'runtime:wsl%3AUbuntu' })
    ]
    useAppStore.setState({ repos })

    callBotRpcMock.mockImplementation(async (_bot, _method, params) => ({
      projects: (params?.repoIds ?? []).map((repoId) =>
        repoId === 'local-1'
          ? { repoId, name: 'local-repo', status: 'local', skillsDir: null, skills: [] }
          : { repoId, name: 'gpu-repo', status: 'remote', skillsDir: null, skills: [] }
      )
    }))

    const bot = makeBot({ hostId: 'local', skillProjects: [] })
    const { onChange } = renderSection(bot)

    fireEvent.click(screen.getByRole('button', { name: 'Link a project' }))

    await waitFor(() => {
      expect(screen.getByText('Not available yet')).toBeTruthy()
    })

    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(screen.queryByText('linux-repo')).toBeNull()
    expect(screen.queryByText('wsl-repo')).toBeNull()

    const sshOption = screen.getByRole('option', { name: /gpu-repo/ })
    expect(sshOption.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(sshOption)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('treats projects the bot host reports as missing as unavailable so they cannot be linked', async () => {
    const repos: Repo[] = [
      makeRepo('linux-ok', 'healthy-repo', { executionHostId: 'runtime:linux-srv' }),
      makeRepo('linux-gone', 'stale-repo', { executionHostId: 'runtime:linux-srv' })
    ]
    useAppStore.setState({ repos })

    callBotRpcMock.mockImplementation(async (_bot, _method, params) => ({
      projects: (params?.repoIds ?? []).map((repoId) =>
        repoId === 'linux-ok'
          ? { repoId, name: 'healthy-repo', status: 'local', skillsDir: null, skills: [] }
          : { repoId, name: repoId, status: 'missing', skillsDir: null, skills: [] }
      )
    }))

    const bot = makeBot({ hostId: 'runtime:linux-srv', skillProjects: [] })
    const { onChange } = renderSection(bot)

    fireEvent.click(screen.getByRole('button', { name: 'Link a project' }))

    await waitFor(() => {
      expect(screen.getByText('This project is no longer in Orca.')).toBeTruthy()
    })

    const staleOption = screen.getByRole('option', { name: /stale-repo/ })
    expect(staleOption.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(staleOption)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('lets an existing wrong foreign-host link be removed from both the linked list and the picker', async () => {
    const repos: Repo[] = [
      makeRepo('mac-foreign-uuid', 'mac-project'),
      makeRepo('linux-ok', 'linux-project', { executionHostId: 'runtime:linux-srv' })
    ]
    useAppStore.setState({ repos })

    callBotRpcMock.mockImplementation(async (_bot, _method, params) => ({
      projects: (params?.repoIds ?? []).map((repoId) =>
        repoId === 'linux-ok'
          ? { repoId, name: 'linux-project', status: 'local', skillsDir: null, skills: [] }
          : { repoId, name: repoId, status: 'missing', skillsDir: null, skills: [] }
      )
    }))

    const bot = makeBot({ hostId: 'runtime:linux-srv', skillProjects: ['mac-foreign-uuid'] })
    const { onChange } = renderSection(bot)

    await waitFor(() => {
      expect(screen.getByText('This project is no longer in Orca.')).toBeTruthy()
    })
    // Header summary must not show the foreign host's displayName as an active skill source.
    expect(screen.queryByText('mac-project')).toBeNull()

    // Removing from the linked rows works.
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(onChange).toHaveBeenLastCalledWith([])

    onChange.mockClear()

    // Opening the picker still shows the existing wrong link checked and enabled so it can be unlinked there too.
    fireEvent.click(screen.getByRole('button', { name: 'Link a project' }))
    await waitFor(() => {
      expect(screen.getByRole('option', { name: /mac-foreign-uuid/ })).toBeTruthy()
    })

    const wrongLinkOption = screen.getByRole('option', { name: /mac-foreign-uuid/ })
    expect(wrongLinkOption.getAttribute('aria-disabled')).not.toBe('true')
    expect(screen.queryByRole('option', { name: /mac-project/ })).toBeNull()

    fireEvent.click(wrongLinkOption)
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('clears cached scan views when switching to a bot on a different host', async () => {
    useAppStore.setState({
      repos: [
        makeRepo('shared-id', 'mac-repo'),
        makeRepo('shared-id', 'linux-repo', { executionHostId: 'runtime:linux-srv' })
      ]
    })

    let resolveLinuxScan: ((value: { projects: BotSkillProjectView[] }) => void) | undefined
    callBotRpcMock.mockImplementation((bot, _method, params) => {
      if (params?.botId) {
        return Promise.resolve({ projects: [] })
      }
      if (bot.hostId === 'local') {
        return Promise.resolve({
          projects: [
            {
              repoId: 'shared-id',
              name: 'mac-repo',
              status: 'local',
              skillsDir: '/mac/.agents/skills',
              skills: [{ name: 'mac-skill', description: 'Only on Mac' }]
            }
          ]
        })
      }
      return new Promise((resolve) => {
        resolveLinuxScan = resolve
      })
    })

    const macBot = makeBot({ id: 'mac-bot', hostId: 'local', skillProjects: ['shared-id'] })
    const linuxBot = makeBot({
      id: 'linux-bot',
      hostId: 'runtime:linux-srv',
      skillProjects: ['shared-id']
    })

    const { rerender } = renderSection(macBot)
    await waitFor(() => {
      expect(screen.getByText('1 skill')).toBeTruthy()
    })

    rerender(
      <TooltipProvider delayDuration={0}>
        <BotSkillsSection bot={linuxBot} onChange={vi.fn()} />
      </TooltipProvider>
    )

    // Before the Linux scan resolves, Mac's scan result must not leak onto the Linux bot.
    expect(screen.queryByText('1 skill')).toBeNull()
    expect(screen.getAllByText('Reading its skills…').length).toBeGreaterThanOrEqual(1)

    resolveLinuxScan?.({
      projects: [
        { repoId: 'shared-id', name: 'shared-id', status: 'missing', skillsDir: null, skills: [] }
      ]
    })
    await waitFor(() => {
      expect(screen.getByText('This project is no longer in Orca.')).toBeTruthy()
    })
  })
})
