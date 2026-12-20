import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'
import { activateAiVaultResumeWorkspace } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { notifyAiVaultSessionQueued } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'

/** A launch that opened, with the new tab's local id (a paired host's mirrored one once it arrives),
 *  or the host's refusal, unreported. */
export type AiVaultRevealOutcome =
  | { opened: { tabId: string | null; mirrored: boolean } }
  | { failed: string }

/** Launches and reveals the session, leaving any failure for the caller to report. */
export async function launchAiVaultSessionAndRevealOutcome(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0]
): Promise<AiVaultRevealOutcome> {
  const launch = launchAiVaultSessionInNewTab(args)
  let tabId = launch.tabId
  if (launch.tabId === null) {
    const outcome = await launch.runtimeLaunch
    if (outcome.status === 'failed') {
      return { failed: outcome.message }
    }
    tabId = outcome.mirroredTabId ?? null
  }
  if (useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAiVaultResumeWorkspace(args.worktreeId)
  }
  notifyAiVaultSessionQueued(args.agent)
  return { opened: { tabId, mirrored: launch.tabId === null } }
}

export function aiVaultLaunchFailureText(
  agent: Parameters<typeof launchAiVaultSessionInNewTab>[0]['agent'],
  message: string
): string {
  return (
    message ||
    translate(
      'auto.lib.launch.agent.in.new.tab.11cce5cc77',
      'Could not launch {{value0}} in a new terminal.',
      { value0: agentLabel(agent) }
    )
  )
}

/** Resolves to the new terminal tab's id when this client created it, else null. */
export async function launchAiVaultSessionAndReveal(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0],
  describeFailure: (message: string) => string = (message) => message,
  shouldReveal: () => boolean = () => true
): Promise<string | null> {
  const launch = launchAiVaultSessionInNewTab(args)
  if (launch.tabId === null) {
    const outcome = await launch.runtimeLaunch
    if (outcome.status === 'failed') {
      toast.error(describeFailure(outcome.message) || aiVaultLaunchFailureText(args.agent, ''))
      return null
    }
  }
  if (shouldReveal() && useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAiVaultResumeWorkspace(args.worktreeId)
  }
  notifyAiVaultSessionQueued(args.agent)
  return launch.tabId
}
