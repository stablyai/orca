import { afterEach, expect, it, vi } from 'vitest'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { firstLookRows } from '../../shared/bots/look-around/bot-first-look'
import { formatWorktreePs, oneLine } from './worktree-ps-format'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const AGENT: RuntimeWorktreeAgentRow = {
  paneKey: 'tab-1:pane-1',
  address: 'term_a',
  parentPaneKey: null,
  state: 'working',
  agentType: 'claude',
  prompt: '',
  taskTitle: null,
  displayName: null,
  lastAssistantMessage: null,
  toolName: null,
  toolInput: null,
  interrupted: false,
  stateStartedAt: 0,
  updatedAt: 0
}

function psRow(
  path: string,
  overrides: Partial<RuntimeWorktreePsSummary> = {}
): RuntimeWorktreePsSummary {
  return {
    worktreeId: `repo1::${path}`,
    repoId: 'repo1',
    repo: 'orca',
    path,
    branch: 'feature',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'feature',
    workspaceStatus: 'in-progress',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    lastOutputAt: null,
    preview: '',
    status: 'inactive',
    agents: [],
    ...overrides
  }
}

function psText(row: RuntimeWorktreePsSummary): string {
  return formatWorktreePs({ worktrees: [row], totalCount: 1, truncated: false }, 0)
}

function firstLookWorkspaceCount(output: string): number | undefined {
  const rows = firstLookRows(
    [
      {
        id: 'first-turn',
        role: 'assistant',
        source: 'transcript',
        timestamp: 1,
        blocks: [
          { type: 'tool-call', name: 'Bash', callId: '1', input: { command: 'orca worktree ps' } },
          { type: 'tool-result', callId: '1', output, isError: false }
        ]
      }
    ],
    true
  )
  return rows.find((row) => row.area === 'workspaces')?.count
}

it('does not split an emoji at the 240-code-unit cut', () => {
  const a238 = 'a'.repeat(238)
  expect(oneLine(`${a238}😀tail`)).toBe(`${a238}…`)
})

it('quotes a worktree id whose path has a space so the --worktree hint pastes as one argument', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')

  expect(psText(psRow('/tmp/my work')).split('\n')).toContain("--worktree 'id:repo1::/tmp/my work'")
})

it('counts a spaced-path workspace in the bot first look from the real ps text', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')

  expect(firstLookWorkspaceCount(psText(psRow('/tmp/my work', { agents: [AGENT] })))).toBe(1)
})

it('counts a Windows-path workspace in the bot first look from the real ps text', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  for (const name of [
    'ORCA_CLI_WSL_DISTRO',
    'ORCA_TERMINAL_WINDOWS_SHELL',
    'ORCA_WINDOWS_SHELL',
    'MSYSTEM',
    'PROMPT'
  ]) {
    vi.stubEnv(name, '')
  }
  const output = psText(psRow('C:\\Users\\me\\orca', { agents: [AGENT] }))

  expect(output.split('\n')).toContain('--worktree "id:repo1::C:\\Users\\me\\orca"')
  expect(firstLookWorkspaceCount(output)).toBe(1)
})
