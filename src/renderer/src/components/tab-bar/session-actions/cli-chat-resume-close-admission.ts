import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { agentLabel } from '../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { askHostCreateSupport } from '@/lib/agent-session/launch/structured-agent-session-host-admission'
import { structuredChatUnavailableToast } from '@/lib/agent-session/launch/structured-agent-session-launch-failure'
import { notifyHostPermissionRefused } from '@/lib/agent-session/launch/structured-agent-session-launch-permission-notice'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { readStructuredChatHostPermissionVerdict } from '@/runtime/native-chat/host-capabilities/structured-chat-host-permission'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { probePtyRunningWork } from '../../terminal/tab-lifecycle/pty-running-work-probe'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import { STRUCTURED_AGENT_SESSION_CLOSE_TERMINAL_FOR_CHAT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { namesCliConversation } from '../../../../../shared/agent-session/view/structured-agent-cli-conversation-adoption'
import {
  cliChatResumeCloseFromProbe,
  type CliChatResumeAdmittedClose,
  type CliChatResumeClose
} from '../../../../../shared/agent-session/view/cli-chat-resume-close-verdict'
import { reportCliChatResumeOwner } from './cli-chat-resume-feedback'
import {
  isWorkerTaskOpenRefusal,
  siblingPaneHasUnsettledWorkerDispatch,
  workerTaskOpenToastMessage
} from '@/lib/agent-session/resume/history/cli-chat-resume-worker-guard'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { agentSessionRefusalFailure } from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import { cliChatResumeClosingPaneKeys } from './cli-chat-resume-close-terminal'
import { offlineWslResumeRefusalText } from '@/lib/agent-session/resume/history/offline-wsl-resume-refusal'
import { cliConversationExitGuidance } from '@/lib/agent-session/resume/history/cli-conversation-exit-guidance'
import { structuredLaunchesHoldingIdentity } from '@/lib/agent-session/launch/structured-agent-session-launch-holders'
import { structuredLaunchIdentity } from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import { openStructuredAgentSessionProvisionalTab } from '@/lib/agent-session/launch/structured-agent-session-launch-surface'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { CliChatResumeSource } from './cli-chat-resume-source'
import type { AgentSessionLaunchPlan } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import type { StructuredLaunchState } from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'

/** Only the host's proof that the pane's shell runs nothing shows its agent quit. */
async function paneClose(
  source: CliChatResumeSource,
  signal: AbortSignal
): Promise<CliChatResumeClose> {
  const leafId = source.paneKey.slice(source.tabId.length + 1)
  const ptyId =
    useAppStore.getState().terminalLayoutsByTabId[source.tabId]?.ptyIdsByLeafId?.[leafId]
  // Unbound here is unverifiable, not quit: the close resolves the pane on its host.
  if (!ptyId) {
    return 'close'
  }
  const [probe] = await waitForPromiseWithSignal(
    probePtyRunningWork([ptyId], { timeoutMs: 5_000 }),
    signal
  )
  return cliChatResumeCloseFromProbe(probe, source.agent)
}

export type LaunchHeld = { holder?: StructuredLaunchState }

/** Starts the chat unless one already opening this conversation here would be joined, kept in
 *  `held`: joining a chat whose start is unconfirmed re-sends its create beside the running CLI. */
export function withoutJoiningLaunchHolder(
  plan: AgentSessionLaunchPlan,
  source: CliChatResumeSource,
  agent: TuiAgent,
  held: LaunchHeld
): AgentSessionLaunchPlan {
  const identity = structuredLaunchIdentity(source.workspaceId, agent, {
    resumeFrom: { providerSessionId: source.providerSessionId },
    executionHostId: source.executionHostId
  })
  return {
    ...plan,
    begin: (hooks, target) => {
      held.holder = structuredLaunchesHoldingIdentity((candidate) => candidate === identity).at(-1)
      return held.holder ? null : plan.begin(hooks, target)
    }
  }
}

/** Main's answer to a chat that already holds the conversation, for one still opening: the header
 *  shows it, the menu says so; the terminal stays. */
export async function showCliChatResumeLaunchHolder(
  holder: StructuredLaunchState,
  openOwner: boolean,
  target: RuntimeClientTarget
): Promise<void> {
  if (!openOwner) {
    await reportCliChatResumeOwner(undefined, openOwner, target)
    return
  }
  const { worktreeId, executionHostId, sessionId, agent } = holder.intent
  openStructuredAgentSessionProvisionalTab({ worktreeId, executionHostId, sessionId, agent })
}

/** How continuing treats the terminal; null when a check refused and said so, or the source changed. */
export async function admitCliChatResumeClose(
  source: CliChatResumeSource,
  agent: TuiAgent,
  target: RuntimeClientTarget,
  openOwner: boolean,
  isCurrent: () => boolean,
  signal: AbortSignal
): Promise<CliChatResumeAdmittedClose | null> {
  const closeSupported = await waitForPromiseWithSignal(
    structuredAgentSessionHostSupports(
      target,
      STRUCTURED_AGENT_SESSION_CLOSE_TERMINAL_FOR_CHAT_RUNTIME_CAPABILITY
    ),
    signal
  )
  // A host that cannot close, or an agent that already quit, leaves the terminal; main's create runs.
  const close = closeSupported ? await paneClose(source, signal) : 'closeUnsupported'
  if (!isCurrent()) {
    return null
  }
  if (close === 'keep' || close === 'closeUnsupported') {
    return close
  }
  const state = useAppStore.getState()
  // Main's answer to a chat that already holds the conversation; the host's create judges terminals.
  const ownerRow = Array.from(state.agentStatusByPaneKey.values()).find(
    (row) =>
      row.terminalResumeEligible === false &&
      !!row.worktreeId &&
      getExecutionHostIdForWorktree(state, row.worktreeId) === source.executionHostId &&
      namesCliConversation(row, agent, source.providerSessionId)
  )
  const ownerTab = ownerRow?.worktreeId
    ? state.unifiedTabsByWorktree[ownerRow.worktreeId]?.find((tab) => tab.id === ownerRow.tabId)
    : undefined
  if (ownerRow?.worktreeId && ownerTab) {
    await reportCliChatResumeOwner(
      { sessionId: ownerTab.entityId, workspaceId: ownerRow.worktreeId },
      openOwner,
      target
    )
    return null
  }
  // The host's create refuses another terminal running the conversation, or one saved in another
  // folder; asked now, this terminal stays open. Its own panes are left out: the close stops them
  // before create.
  const support = await waitForPromiseWithSignal(
    askHostCreateSupport(
      target,
      toRuntimeWorktreeSelector(source.workspaceId),
      agent,
      {
        providerSessionId: source.providerSessionId,
        closingPaneKeys: cliChatResumeClosingPaneKeys(state, source)
      },
      { signal, agentCopy: source.agentCopy }
    ),
    signal
  )
  if (!isCurrent()) {
    return null
  }
  if (support.kind === 'refused') {
    const isIdentityRefusal = support.refusal.code === 'agent_session_identity_required'
    toast.error(
      isWorkerTaskOpenRefusal(support.refusal)
        ? workerTaskOpenToastMessage()
        : isIdentityRefusal && support.refusal.details?.reason === 'transcriptNotFound'
          ? translate(
              'components.native-chat.resumeInNewChat.notSavedYet',
              "{{agent}} hasn't saved this conversation yet. Try again after it replies.",
              { agent: agentLabel(source.agent) }
            )
          : isIdentityRefusal
            ? agentSessionWriteFailureText(
                agentSessionRefusalFailure(support.refusal),
                'read-history'
              )
            : (offlineWslResumeRefusalText(agentSessionRefusalFailure(support.refusal)) ??
              cliConversationExitGuidance(source.agent))
    )
    return null
  }
  if (support.kind === 'declined') {
    const { description, action } = structuredChatUnavailableToast(
      support.reason,
      source.workspaceId
    )
    toast.error(description, action ? { action } : undefined)
    return null
  }
  // A host that could not say whether it checked the other writers still lets the switch go on:
  // the create judges them again.
  if (support.kind !== 'admitted') {
    throw new Error('chat unavailable')
  }
  const permission = await readStructuredChatHostPermissionVerdict(target, agent)
  if (permission.kind === 'unreachable') {
    throw new Error('chat unavailable')
  }
  if (permission.kind !== 'allowed') {
    notifyHostPermissionRefused(agent, permission.kind)
    return null
  }
  if (!isCurrent()) {
    return null
  }
  // Hosts that predate their own worker check admit the close.
  if (siblingPaneHasUnsettledWorkerDispatch(useAppStore.getState(), source)) {
    toast.error(workerTaskOpenToastMessage())
    return null
  }
  return close
}
