import { expect, it, vi } from 'vitest'
import { ACTIVE_CLAUDE_ACCOUNT } from '../../../../shared/claude/project-claude-account-preference'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/orca-agent-teams-plan-test' } }))

const { buildRuntimeAgentTeamsLaunchPlan } = await import('./agent-teams-launch-plan')
const { terminalCreatePinnedClaudeAccountId } =
  await import('./terminal-create-claude-account-field')

const createTeamEnv = vi.fn(() => ({ ORCA_AGENT_TEAMS_TEAM_ID: 'team-1' }))

const DEAD_TEAM_ENV = {
  KEEP: 'yes',
  PATH: '/shim:/usr/bin',
  TERM: 'screen-256color',
  TMUX: '/tmp/orca-claude-agent-teams/team-0,0,1',
  TMUX_PANE: '%1',
  ORCA_AGENT_TEAMS_TEAM_ID: 'team-0',
  ORCA_AGENT_TEAMS_TOKEN: 'dead',
  ORCA_AGENT_TEAMS_SHIM_DIR: '/shim',
  ORCA_AGENT_TEAMS_SHIM_BIN: '/usr/local/bin/orca'
}

function plan(command: string, pinnedClaudeAccountId: string | undefined) {
  createTeamEnv.mockClear()
  return buildRuntimeAgentTeamsLaunchPlan({
    launch: {
      command,
      launchAgent: 'claude',
      launchConfig: { agentCommand: command, agentArgs: '', agentEnv: DEAD_TEAM_ENV }
    },
    pinnedClaudeAccountId,
    claudeAgentTeamsMode: 'native-panes-shim',
    launchEnv: DEAD_TEAM_ENV,
    adoptedBeforeLaunch: false,
    createTeamEnv
  })
}

it.each(['claude', 'claude --teammate-mode auto --resume s-1'])(
  'keeps the teammates of a pinned `%s` in-process, on its account',
  async (command) => {
    const result = await plan(command, 'acct-b')

    expect(createTeamEnv).not.toHaveBeenCalled()
    for (const launched of [result.plan?.command, result.effectiveLaunchConfig?.agentCommand]) {
      expect(launched).toContain('--teammate-mode in-process')
      expect(launched).not.toContain('--teammate-mode auto')
    }
    expect(result.launchEnv).toEqual({ KEEP: 'yes', PATH: '/usr/bin' })
    expect(result.effectiveLaunchConfig?.agentEnv).toEqual({
      KEEP: 'yes',
      PATH: '/usr/bin',
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1'
    })
  }
)

it('knows a pin from the project, the launch prompt or --account before the spawn', () => {
  const store = {
    getRepo: () => ({
      id: 'repo-1',
      path: '/repo',
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0,
      agentAccounts: { claude: { mode: 'account' as const, accountId: 'acct-project' } }
    })
  }
  const at = { worktreeId: 'repo-1::/repo' }
  expect(terminalCreatePinnedClaudeAccountId(store, {}, at)).toBe('acct-project')
  expect(
    terminalCreatePinnedClaudeAccountId(store, { launchClaudeAccountId: 'acct-asked' }, at)
  ).toBe('acct-asked')
  expect(terminalCreatePinnedClaudeAccountId(store, { claudeAccountId: 'acct-flag' }, at)).toBe(
    'acct-flag'
  )
  expect(
    terminalCreatePinnedClaudeAccountId(store, { launchClaudeAccountId: ACTIVE_CLAUDE_ACCOUNT }, at)
  ).toBeUndefined()
})
