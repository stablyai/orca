import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'

const { getConnectedWorkspacesMock, listTeamsForAgentMock, listIssuesMock } = vi.hoisted(() => ({
  getConnectedWorkspacesMock: vi.fn(),
  listTeamsForAgentMock: vi.fn(),
  listIssuesMock: vi.fn()
}))

vi.mock('../../../linear/issues/context/issue-context-resolution', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConnectedWorkspaces: getConnectedWorkspacesMock
}))

vi.mock('../../../linear/teams/linear-team-queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listTeamsForAgent: listTeamsForAgentMock
}))

vi.mock('../../../linear/issues/linear-issue-listing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listIssues: listIssuesMock
}))

import { RuntimeLinearReadCommands } from './runtime-linear-read-commands'

const connectedWorkspace: LinearWorkspace = {
  id: 'workspace-1',
  organizationId: 'org-1',
  organizationName: 'Acme',
  displayName: 'Ada',
  email: null
}

function createCommands(): RuntimeLinearReadCommands {
  const unused = (): never => {
    throw new Error('not used by list reads')
  }
  return new RuntimeLinearReadCommands({
    runtimeAvailable: () => true,
    showTerminal: unused,
    resolveWorkspaceSelector: unused,
    listResolvedWorktrees: unused,
    setWorktreeMeta: unused,
    emitClientEvent: unused
  })
}

describe('RuntimeLinearReadCommands list reads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    listTeamsForAgentMock.mockResolvedValue({ teams: [], errors: [] })
    listIssuesMock.mockResolvedValue({ items: [] })
  })

  it('rejects team and issue lists with linear_not_connected when no workspace is connected', async () => {
    getConnectedWorkspacesMock.mockResolvedValue([])
    const commands = createCommands()

    await expect(commands.linearTeamListForAgents({})).rejects.toMatchObject({
      code: 'linear_not_connected'
    })
    await expect(commands.linearIssueListForAgents({})).rejects.toMatchObject({
      code: 'linear_not_connected'
    })
  })

  it('returns empty team and issue lists when a connected workspace has no results', async () => {
    getConnectedWorkspacesMock.mockResolvedValue([connectedWorkspace])
    const commands = createCommands()

    const teams = await commands.linearTeamListForAgents({})
    const issues = await commands.linearIssueListForAgents({})

    expect(teams.teams).toEqual([])
    expect(teams.meta).toMatchObject({ returned: 0, partial: false })
    expect(issues.issues).toEqual([])
    expect(issues.meta).toMatchObject({ returned: 0, hasMore: false, partial: false })
  })
})
