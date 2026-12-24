import { linearError } from '../../../linear/issues/context/linear-access-errors'
import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import { getTeamLabelsOrThrow as getLinearTeamLabelsOrThrow } from '../../../linear/teams/linear-team-queries'
import { mapLinearReadFailure } from './linear-read-failure'

export async function resolveLinearLabelsForIssue(
  issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  inputs: string[],
  workspaceId: string,
  signal?: AbortSignal
): Promise<{ id: string; name: string }[]> {
  signal?.throwIfAborted()
  const labels = await getLinearTeamLabelsForWrite(issue.team.id, workspaceId, signal)
  const resolved = inputs.map((input) => {
    const normalized = input.toLowerCase()
    const idMatch = labels.find((label) => label.id.toLowerCase() === normalized)
    if (idMatch) {
      return { id: idMatch.id, name: idMatch.name }
    }
    const nameMatches = labels.filter((label) => label.name.toLowerCase() === normalized)
    if (nameMatches.length === 1) {
      return { id: nameMatches[0].id, name: nameMatches[0].name }
    }
    throw linearError(
      'linear_invalid_label',
      nameMatches.length === 0
        ? `No label exactly matched "${input}".`
        : `Multiple labels exactly matched "${input}".`,
      {
        labels: labels.map((label) => ({ id: label.id, name: label.name })),
        nextSteps: ['Run `orca linear team labels --team <key-or-id> --json` and retry by id.']
      }
    )
  })
  return Array.from(new Map(resolved.map((label) => [label.id, label])).values())
}

export async function resolveLinearLabelsForTeam(
  teamId: string,
  inputs: string[],
  workspaceId: string,
  signal?: AbortSignal
): Promise<{ id: string; name: string }[]> {
  signal?.throwIfAborted()
  const labels = await getLinearTeamLabelsForWrite(teamId, workspaceId, signal)
  const resolved = inputs.map((input) => {
    const normalized = input.toLowerCase()
    const idMatch = labels.find((label) => label.id.toLowerCase() === normalized)
    if (idMatch) {
      return { id: idMatch.id, name: idMatch.name }
    }
    const nameMatches = labels.filter((label) => label.name.toLowerCase() === normalized)
    if (nameMatches.length === 1) {
      return { id: nameMatches[0].id, name: nameMatches[0].name }
    }
    throw linearError(
      'linear_invalid_label',
      nameMatches.length === 0
        ? `No label exactly matched "${input}".`
        : `Multiple labels exactly matched "${input}".`,
      { labels: labels.map((label) => ({ id: label.id, name: label.name })) }
    )
  })
  return Array.from(new Map(resolved.map((label) => [label.id, label])).values())
}

export async function getLinearTeamLabelsForWrite(
  teamId: string,
  workspaceId: string,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof getLinearTeamLabelsOrThrow>>> {
  signal?.throwIfAborted()
  try {
    return await getLinearTeamLabelsOrThrow(teamId, workspaceId, signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
}
