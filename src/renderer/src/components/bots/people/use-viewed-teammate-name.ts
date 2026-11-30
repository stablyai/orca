import { botSharePersonName } from '../../../../../shared/bots/bot-home-of'
import { parsePersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useBotForWorkspace } from '../bot-workspace'

/** The teammate whose own workspace this is, by their share's name; null for any other workspace. */
export function useViewedTeammateName(workspaceId: string): string | null {
  const person = parsePersonWorkspaceKey(workspaceId)
  const bot = useBotForWorkspace(person ? folderWorkspaceKey(person.folderWorkspaceId) : null)
  return bot && person ? botSharePersonName(bot, person.accountId) : null
}
