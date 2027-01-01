import { getTeamStatesOrThrow as getLinearTeamStatesOrThrow } from '../../../linear/teams/linear-team-queries'
import { mapLinearReadFailure } from './linear-read-failure'

export async function getLinearTeamStatesForWrite(
  teamId: string,
  workspaceId: string,
  signal?: AbortSignal
): Promise<Awaited<ReturnType<typeof getLinearTeamStatesOrThrow>>> {
  signal?.throwIfAborted()
  try {
    return await getLinearTeamStatesOrThrow(teamId, workspaceId, signal)
  } catch (error) {
    throw mapLinearReadFailure(error)
  }
}

export function resolveLinearAgentState(
  input: string,
  states: Awaited<ReturnType<typeof getLinearTeamStatesOrThrow>>
): Awaited<ReturnType<typeof getLinearTeamStatesOrThrow>>[number] | null {
  const normalized = input.toLowerCase()
  const exact = states.find(
    (state) => state.id.toLowerCase() === normalized || state.name.toLowerCase() === normalized
  )
  // Accept MCP lifecycle types, but explicit ids/names win collisions.
  return exact ?? states.find((state) => state.type.toLowerCase() === normalized) ?? null
}
