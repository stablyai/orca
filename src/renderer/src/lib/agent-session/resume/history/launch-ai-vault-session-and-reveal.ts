import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { launchAiVaultSessionInNewTab } from './launch-ai-vault-session'
import { activateAiVaultResumeWorkspace } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch'
import { notifyAiVaultSessionQueued } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-launch-feedback'
import '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-filters'
import { agentLabel } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { closeWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import {
  waitForTerminalTabStartup,
  type TerminalTabStartupState
} from './terminal-tab-startup-wait'

export type AiVaultSessionLaunchOutcome =
  | { kind: 'local'; tabId: string }
  | {
      kind: 'remote'
      tabId: string | null
      /** Present before the mirror reaches this client, so an abandoned handoff can close it. */
      hostTabId?: string
      environmentId?: string
    }
  | { kind: 'failed' }

/** Tells a local tab, a confirmed remote creation and a failure apart; both non-local cases used to be `null`. */
export async function launchAiVaultSessionAndReveal(
  args: Parameters<typeof launchAiVaultSessionInNewTab>[0],
  describeFailure: (message: string) => string = (message) => message
): Promise<AiVaultSessionLaunchOutcome> {
  const launch = launchAiVaultSessionInNewTab(args)
  const tabId = launch.tabId
  let remoteTabId: string | null = null
  let remoteHostTabId: string | undefined
  let remoteEnvironmentId: string | undefined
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
    remoteHostTabId = outcome.hostTabId
    remoteEnvironmentId = outcome.environmentId
  }
  if (useAppStore.getState().activeWorktreeId !== args.worktreeId) {
    activateAiVaultResumeWorkspace(args.worktreeId)
  }
  notifyAiVaultSessionQueued(args.agent)
  return tabId === null
    ? {
        kind: 'remote',
        tabId: remoteTabId,
        ...(remoteHostTabId ? { hostTabId: remoteHostTabId } : {}),
        ...(remoteEnvironmentId ? { environmentId: remoteEnvironmentId } : {})
      }
    : { kind: 'local', tabId }
}

type RetirableAiVaultSessionLaunch = Exclude<AiVaultSessionLaunchOutcome, { kind: 'failed' }>

/** Retire a destination the handoff abandoned; a remote tab may predate its mirror. */
export async function retireAiVaultSessionDestination(
  launched: RetirableAiVaultSessionLaunch,
  worktreeId: string
): Promise<void> {
  if (launched.kind === 'remote' && launched.hostTabId) {
    const outcome = await closeWebRuntimeSessionTab({
      worktreeId,
      tabId: launched.hostTabId,
      ...(launched.environmentId ? { environmentId: launched.environmentId } : {}),
      // A just-created destination has no terminal incarnation for a lifecycle close.
      reason: 'user',
      force: true
    }).catch(() => 'failed' as const)
    // A failed host close may still have a local mirror to retire.
    if (outcome !== 'failed' || !launched.tabId) {
      return
    }
  }
  if (launched.tabId) {
    useAppStore.getState().closeUnifiedTab(launched.tabId, {
      recordInteraction: false,
      preserveWorktreeSelection: true
    })
  }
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
