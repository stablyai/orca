import { beforeEach, expect, it, vi } from 'vitest'
import type { LocalWindowsRuntimePreference } from '#shared/execution-host/project-runtime-preference'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

const { launch, defaultAgent } = vi.hoisted(() => {
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
  return { launch: vi.fn(), defaultAgent: vi.fn() }
})
vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: launch
}))
vi.mock('@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts', () => ({
  resolveDefaultAgentForWorktreeNewTab: defaultAgent
}))

import { useAppStore } from '@/store'
import { explainCommitWithDefaultAgent } from './explain-commit-with-agent'

const CHILD = 'child::C:\\work\\child'
const FOLDER = 'folder:f1'
const initial = useAppStore.getState()
const windows = { kind: 'windows-host' } as const
const wsl = (distro: string) => ({ kind: 'wsl', distro }) as const

beforeEach(() => {
  launch.mockReset()
  defaultAgent.mockReset().mockResolvedValue('claude')
})

async function explainFromFolder(args: {
  child: LocalWindowsRuntimePreference
  sibling: LocalWindowsRuntimePreference
  folderPath?: string
  settings?: Partial<GlobalSettings>
}): Promise<string> {
  const repo = (id: string) => ({
    id,
    path: `C:\\work\\${id}`,
    projectGroupId: 'g',
    executionHostId: 'local'
  })
  const project = (id: string, localWindowsRuntimePreference: LocalWindowsRuntimePreference) => ({
    id,
    sourceRepoIds: [id],
    localWindowsRuntimePreference
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: placement reads only these fields.
  useAppStore.setState({
    ...initial,
    settings: args.settings ?? null,
    activeWorktreeId: FOLDER,
    repos: [repo('child'), repo('sibling')],
    projects: [project('child', args.child), project('sibling', args.sibling)],
    projectGroups: [{ id: 'g', parentGroupId: null, executionHostId: 'local' }],
    folderWorkspaces: [
      {
        id: 'f1',
        projectGroupId: 'g',
        name: 'work',
        folderPath: args.folderPath ?? 'C:\\work',
        executionHostId: 'local'
      }
    ],
    worktreesByRepo: {
      child: [{ id: CHILD, repoId: 'child', path: 'C:\\work\\child', hostId: 'local' }]
    },
    detectedAgentIds: ['claude', 'opencode'],
    localDetectedAgentIdsByContext: {
      host: ['claude', 'opencode'],
      'child:wsl:Ubuntu': ['claude', 'opencode']
    }
  } as never)
  await explainCommitWithDefaultAgent(
    CHILD,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prompt reads only these fields.
    { id: 'abc', displayId: 'abc', subject: 'change' } as never,
    'C:\\work\\child',
    FOLDER
  )
  return launch.mock.calls[0]![0].worktreeId
}

it('runs a WSL repository’s agent in its own workspace when the folder opens native Windows', async () => {
  expect(await explainFromFolder({ child: wsl('Ubuntu'), sibling: windows })).toBe(CHILD)
})

it('runs the agent in its own workspace when the folder opens another WSL distro', async () => {
  const folderPath = '\\\\wsl.localhost\\Debian\\home\\me\\work'
  expect(await explainFromFolder({ child: wsl('Ubuntu'), sibling: windows, folderPath })).toBe(
    CHILD
  )
})

it('runs OpenCode in a WSL repository’s own workspace even when the folder matches', async () => {
  defaultAgent.mockResolvedValue('opencode')
  expect(await explainFromFolder({ child: wsl('Ubuntu'), sibling: wsl('Ubuntu') })).toBe(CHILD)
})

it('runs a native repository’s agent in its own workspace when the Windows shell is WSL', async () => {
  const settings = { terminalWindowsShell: 'wsl.exe', terminalWindowsWslDistro: 'Ubuntu' }
  expect(await explainFromFolder({ child: windows, sibling: windows, settings })).toBe(CHILD)
})

it('keeps the agent beside the graph when the folder runs where the repository does', async () => {
  expect(await explainFromFolder({ child: wsl('Ubuntu'), sibling: wsl('Ubuntu') })).toBe(FOLDER)
  launch.mockReset()
  expect(await explainFromFolder({ child: windows, sibling: windows })).toBe(FOLDER)
})
