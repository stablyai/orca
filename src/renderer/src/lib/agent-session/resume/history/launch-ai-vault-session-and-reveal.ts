import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import type { WorkspaceRevealOptions } from '@/lib/workspace/activation/worktree-activation-outcome'
import { notifyAiVaultSessionQueued } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

/** Resolves to the new terminal tab's id when this client created it, else null. */
export async function launchAiVaultSessionAndReveal(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0],
  describeFailure: (message: string) => string = (message) => message,
  shouldReveal: () => boolean = () => true,
  activation?: Pick<
    WorkspaceRevealOptions,
    'executionHostId' | 'revealInSidebar' | 'clearSidebarFilters'
  >
): Promise<string | null> {
  const launch = launchAiVaultSessionInNewTab(args)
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
  }
  if (shouldReveal() && useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAndRevealWorkspace(args.worktreeId, activation)
  }
  notifyAiVaultSessionQueued(args.agent)
  return launch.tabId
}
