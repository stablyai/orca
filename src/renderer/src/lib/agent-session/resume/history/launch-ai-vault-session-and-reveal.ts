import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'
import { activateAiVaultResumeWorkspace } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { notifyAiVaultSessionQueued } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import {
  waitForTerminalTabStartup,
  type TerminalTabStartupState
} from './terminal-tab-startup-wait'

export type AiVaultSessionLaunchOutcome =
  | { kind: 'local'; tabId: string }
  | { kind: 'remote'; tabId: string | null }
  | { kind: 'failed' }

/** Tells a local tab, a confirmed remote creation and a failure apart; both non-local cases used to be `null`. */
export async function launchAiVaultSessionAndReveal(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0],
  describeFailure: (message: string) => string = (message) => message
): Promise<AiVaultSessionLaunchOutcome> {
  const launch = launchAiVaultSessionInNewTab(args)
  const tabId = launch.tabId
  let remoteTabId: string | null = null
  if (tabId === null) {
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
      return { kind: 'failed' }
    }
    remoteTabId = outcome.mirroredTabId ?? null
  }
  if (useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAiVaultResumeWorkspace(args.worktreeId)
  }
  notifyAiVaultSessionQueued(args.agent)
  return tabId === null ? { kind: 'remote', tabId: remoteTabId } : { kind: 'local', tabId }
}

/** A local tab exists before its pane owns a PTY; closing the source chat before that would lose it on a failed start. */
export function waitForAiVaultTerminalStartup(
  tabId: string,
  worktreeId?: string
): Promise<boolean> {
  return waitForTerminalTabStartup({
    tabId,
    ...(worktreeId ? { worktreeId } : {}),
    getState: (): TerminalTabStartupState => useAppStore.getState(),
    subscribe: (listener) => useAppStore.subscribe(listener)
  })
}
