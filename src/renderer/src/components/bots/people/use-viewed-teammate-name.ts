import { botSharePersonName } from '../../../../../shared/bots/chats/bot-home-of'
import { OWNER_VIEW_ACCOUNT } from '../../../../../shared/workspace/identity/person-workspace-key'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceAgent } from '@/lib/bots/workspaces/bot-workspace'

/** The person whose own workspace this is (a teammate's, or the owner's on a teammate's window), by
 *  their share's name; null for any other workspace. */
export function useViewedTeammateName(workspaceId: string): string | null {
  const t = useTranslate()
  const resolved = useWorkspaceAgent(workspaceId)
  if (!resolved || resolved.person === 'owner') {
    return null
  }
  const { accountId } = resolved.person
  return accountId === OWNER_VIEW_ACCOUNT && !resolved.agent.shareViewer?.ownerName
    ? t('bots.teamShare.owner', 'Owner')
    : botSharePersonName(resolved.agent, accountId)
}
