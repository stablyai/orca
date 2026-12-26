import type { LinearWorkspaceCandidate } from '../../../../shared/linear/agent-result-types'
import type { LinearIssue } from '#shared/linear/issue-types'
import { isLinearIssueUrlResolutionMatch } from '#shared/linear/links'
import type { LinearWorkspace } from '../../../../shared/linear/workspace-types'
import { linearError } from './linear-access-errors'

export function resolveWorkspaceSelector(
  selectors: {
    workspaceId?: string | null
    organizationUrlKey?: string | null
  },
  workspaces: LinearWorkspace[]
): LinearWorkspace | null {
  if (workspaces.length === 0) {
    return null
  }
  const byId = selectors.workspaceId
    ? workspaces.find((workspace) => workspace.id === selectors.workspaceId)
    : null
  const normalizedOrgKey = selectors.organizationUrlKey?.toLowerCase()
  const byOrg = normalizedOrgKey
    ? workspaces.find(
        (workspace) => workspace.organizationUrlKey?.toLowerCase() === normalizedOrgKey
      )
    : null

  if (selectors.workspaceId && !byId) {
    throw unknownWorkspace(selectors.workspaceId)
  }
  if (selectors.organizationUrlKey && !byOrg && !(byId && !byId.organizationUrlKey?.trim())) {
    throw linearError(
      'linear_invalid_workspace',
      `Linear organization ${selectors.organizationUrlKey} is not connected.`,
      {
        nextSteps: ['Connect that Linear workspace or pass --workspace for a connected workspace.']
      }
    )
  }
  if (byId && byOrg && byId.id !== byOrg.id) {
    throw linearError('linear_invalid_workspace', 'The issue URL and --workspace do not match.', {
      nextSteps: [
        `Retry with --workspace ${byOrg.id} or use an issue URL from ${byId.organizationName}.`
      ]
    })
  }
  return byId ?? byOrg ?? null
}

export function assertResolvedIssueMatchesOrganization(
  selectors: { organizationUrlKey?: string | null },
  issue: Pick<LinearIssue, 'identifier' | 'url'>,
  workspace: Pick<LinearWorkspace, 'organizationName' | 'organizationUrlKey'>
): void {
  const workspaceOrgKey = workspace.organizationUrlKey?.trim()
  if (
    !selectors.organizationUrlKey ||
    workspaceOrgKey?.toLowerCase() === selectors.organizationUrlKey.toLowerCase()
  ) {
    return
  }
  if (
    !isLinearIssueUrlResolutionMatch(
      { identifier: issue.identifier, organizationUrlKey: selectors.organizationUrlKey },
      issue
    )
  ) {
    throw linearError('linear_invalid_workspace', 'The issue URL and --workspace do not match.', {
      nextSteps: [
        `Use an issue URL from ${workspace.organizationName} or pass --workspace for ${selectors.organizationUrlKey}.`
      ]
    })
  }
}

export function unknownWorkspace(workspaceId: string): ReturnType<typeof linearError> {
  return linearError('linear_invalid_workspace', `Unknown Linear workspace ${workspaceId}.`, {
    nextSteps: ['Run `orca linear search <query> --workspace all --json` to inspect workspace ids.']
  })
}

export function ambiguousWorkspace(
  workspaces: LinearWorkspace[],
  identifier: string
): ReturnType<typeof linearError> {
  const candidates: LinearWorkspaceCandidate[] = workspaces.map((workspace) => ({
    id: workspace.id,
    name: workspace.organizationName
  }))
  return linearError(
    'linear_workspace_ambiguous',
    `Linear issue ${identifier} exists in more than one workspace.`,
    {
      candidates,
      nextSteps: candidates.map(
        (candidate) => `Retry with --workspace ${candidate.id} for ${candidate.name}.`
      )
    }
  )
}
