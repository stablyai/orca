import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'
import { activateAiVaultResumeWorkspace } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { notifyAiVaultSessionQueued } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

/** Resolves to the new terminal tab's id on this client: one it created, or a paired host's mirrored tab
 *  once the host names it (the tab may arrive a moment later). Null otherwise. */
export async function launchAiVaultSessionAndReveal(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0],
  describeFailure: (message: string) => string = (message) => message,
  shouldReveal: () => boolean = () => true
): Promise<string | null> {
  const launch = launchAiVaultSessionInNewTab(args)
  let tabId = launch.tabId
  if (launch.tabId === null) {
    const outcome = await launch.runtimeLaunch
    if (outcome.status === 'failed') {
      toast.error(
        describeFailure(outcome.message) ||
          translate(
            'auto.lib.launch.agent.in.new.tab.11cce5cc77',
            'Could not launch {{value0}} in a new terminal.',
            { value0: agentLabel(args.agent) }
          )
      )
      return null
    }
    tabId = outcome.mirroredTabId ?? null
  }
  if (shouldReveal() && useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAiVaultResumeWorkspace(args.worktreeId)
  }
  notifyAiVaultSessionQueued(args.agent)
  return tabId
}
