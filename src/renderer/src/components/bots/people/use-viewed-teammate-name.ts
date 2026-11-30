import { botSharePersonName } from '../../../../../shared/bots/bot-home-of'
import { useWorkspaceAgent } from '../bot-workspace'

/** The teammate whose own workspace this is, by their share's name; null for any other workspace. */
export function useViewedTeammateName(workspaceId: string): string | null {
  const resolved = useWorkspaceAgent(workspaceId)
  return resolved && resolved.person !== 'owner'
    ? botSharePersonName(resolved.agent, resolved.person.accountId)
    : null
}
