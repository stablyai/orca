import { listedModelDescribing } from '../../../../src/shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import { readMobileQuickCommandModels } from '../../terminal/quick-commands/quick-command-models'
import type { MobileQuickCommandLaunch } from '../../terminal/quick-commands/quick-commands'
import type { MobileSessionTab } from '../tabs/mobile-session-tabs'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { triggerError } from '../../platform/haptics/haptics'
import {
  AGENT_LAUNCH_UPDATE_REQUIRED_MESSAGE,
  launchAgentInExistingWorkspace
} from './mobile-existing-agent-launch'
import { reserveMobileAgentLaunch } from './mobile-agent-launch-reservation'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { agentPromptNotSentMessage } from './mobile-prompted-agent-launch'
import { readAgentLaunchNotice } from './agent-launch-request'
import { translate } from '../../i18n/mobile-i18n'
import {
  isLaunchedSurfaceListed,
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch,
  type PendingSessionSelection
} from '../tabs/pending-session-selection'

export const PROMPT_UNCONFIRMED_MESSAGE =
  "The agent started, but couldn't confirm the prompt was sent."
export const NOTES_UNCONFIRMED_MESSAGE =
  "The agent started, but couldn't confirm the notes were sent."

export type NewTabAgentLaunchOptions = MobileQuickCommandLaunch['options'] & {
  onPromptSent?: () => void
  /** Show the tab as a terminal even when the agent it runs would open as a chat. */
  terminalView?: boolean
  chatOnly?: boolean
}

// Shell commands and unsent drafts require plain terminals rather than agent.launch.
export function launchesThroughHost(options: NewTabAgentLaunchOptions | undefined): boolean {
  return options?.startupCommand === undefined && options?.enter !== false
}

// Host placement uses the parent tab id for terminal panes.
function hostTabIdOf(
  tabs: readonly MobileSessionTab[],
  sessionTabId: string | null | undefined
): string | undefined {
  const tab = sessionTabId ? tabs.find((candidate) => candidate.id === sessionTabId) : undefined
  if (!tab) {
    return undefined
  }
  return tab.type === 'terminal' ? tab.parentTabId : tab.id
}

// Listed tabs may precede prompt-delivery replies; false permits fallback only when this host started nothing.
export async function launchNewTabAgentThroughHost(args: {
  client: RpcClient
  hostCapabilities: readonly string[] | null | undefined
  worktreeId: string
  agent: TuiAgent
  options: NewTabAgentLaunchOptions | undefined
  /** Chat or CLI from the New Tab sheet; a chat that can't open here starts the CLI. */
  nativeChatDefault?: boolean
  lock: string
  activeSessionTabId?: string | null
  pendingSelectionRef: { current: PendingSessionSelection | null }
  fetchSessionTabs: () => Promise<void>
  getSessionTabs: () => readonly MobileSessionTab[]
  showToast: (message: string, durationMs?: number) => void
  reportCreateFailure: (hostReason: string) => void
  setCreateError: (message: string) => void
}): Promise<boolean> {
  const { options, pendingSelectionRef, showToast } = args
  const prompt = options?.agentPrompt ?? options?.initialPrompt
  const reservation = reserveMobileAgentLaunch(args.agent, args.hostCapabilities, randomV4Uuid)
  // A tab picked during model verification or prompt delivery must win over this launch.
  pendingSelectionRef.current = {
    ...launchedSelection(args.lock, reservation, null),
    terminalView: options?.terminalView
  }
  const model = options?.sessionOptions?.model
  if (model) {
    const models = await readMobileQuickCommandModels(args.client, args.agent, args.worktreeId)
    if (!listedModelDescribing(models, undefined, model)) {
      pendingSelectionRef.current = withoutUnansweredLaunch(pendingSelectionRef.current, args.lock)
      args.reportCreateFailure(
        translate(
          'session.quickCommandLaunch.modelUnavailable',
          'Cannot verify model {{model}} on this host. Edit the quick command or try again.',
          { model }
        )
      )
      return true
    }
  }
  const afterTabId = args.hostCapabilities?.includes(AGENT_LAUNCH_PLACEMENT_RUNTIME_CAPABILITY)
    ? hostTabIdOf(args.getSessionTabs(), args.activeSessionTabId)
    : undefined
  const launched = await launchAgentInExistingWorkspace({
    client: args.client,
    hostCapabilities: args.hostCapabilities,
    worktreeId: args.worktreeId,
    agent: args.agent,
    surface: options?.chatOnly ? 'chat' : undefined,
    nativeChatDefault: args.nativeChatDefault,
    reservation,
    ...(options?.sessionOptions ? { sessionOptions: options.sessionOptions } : {}),
    ...(afterTabId ? { placement: { afterTabId } } : {}),
    ...(prompt?.trim() ? { prompt: { text: prompt, delivery: 'submit' as const } } : {}),
    ...(options?.agentPrompt
      ? { launchSource: 'quick_command' }
      : options?.initialPrompt
        ? { launchSource: 'diff_notes_send' }
        : {})
  })
  if (launched.kind === 'unsupported') {
    pendingSelectionRef.current = withoutUnansweredLaunch(pendingSelectionRef.current, args.lock)
    if (options?.chatOnly) {
      args.reportCreateFailure(AGENT_LAUNCH_UPDATE_REQUIRED_MESSAGE)
      return true
    }
    if (options?.sessionOptions) {
      args.reportCreateFailure(
        translate(
          'session.quickCommandLaunch.updateHost',
          'Update the host to run this quick command with launch options.'
        )
      )
      return true
    }
    return false
  }
  if (launched.kind === 'failed') {
    args.reportCreateFailure(launched.message)
    return true
  }
  if (launched.kind === 'tab-closed') {
    // Closing the newly opened tab is a user action, so settle silently.
    pendingSelectionRef.current = withoutUnansweredLaunch(pendingSelectionRef.current, args.lock)
    return true
  }
  if (launched.kind === 'unknown') {
    // A listed tab proves startup, leaving only prompt delivery uncertain; keep notes unsent.
    if (isLaunchedSurfaceListed(args.getSessionTabs(), reservation)) {
      if (prompt?.trim()) {
        triggerError()
        showToast(
          options?.initialPrompt
            ? translate(
                'session.newTabAgentHostLaunch.notesUnconfirmed',
                "The agent started, but couldn't confirm the notes were sent."
              )
            : translate(
                'session.newTabAgentHostLaunch.promptUnconfirmed',
                "The agent started, but couldn't confirm the prompt was sent."
              ),
          2400
        )
      }
      return true
    }
    // Never start a second agent when the first may already be running.
    args.setCreateError(launched.message)
    triggerError()
    showToast(launched.message, 1800)
    return true
  }
  const { outcome } = launched.result
  const warning = readAgentLaunchNotice(launched.result)
  // An older host ignores the reservation, so the reply's own ids are the fallback.
  pendingSelectionRef.current = withLaunchReply(
    pendingSelectionRef.current,
    args.lock,
    outcome.kind === 'structured' ? { sessionId: outcome.sessionId } : { handle: outcome.handle }
  )
  // Refresh immediately because the host publishes the tab before replying.
  void args.fetchSessionTabs()
  if (launched.promptDelivered === false) {
    triggerError()
    showToast(
      options?.initialPrompt
        ? translate(
            'session.newTabAgentHostLaunch.notesNotSent',
            "The agent started, but the notes weren't sent."
          )
        : agentPromptNotSentMessage(),
      2400
    )
  } else if (launched.promptDelivered && options?.initialPrompt) {
    showToast(
      options.successToast ?? translate('session.newTabAgentHostLaunch.notesSent', 'Notes sent')
    )
    options.onPromptSent?.()
  } else if (warning) {
    // Host notices are full sentences, such as why a chat started as a terminal.
    showToast(warning, 6000)
  }
  return true
}
