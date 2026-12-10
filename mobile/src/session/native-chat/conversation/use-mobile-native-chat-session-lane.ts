import { useCallback, useMemo } from 'react'
import type { MobileSessionItemLink } from '../../mobile-session-item-target'
import { useMobileNativeChatDraftInputs } from '../composer/drafts/mobile-native-chat-draft-inputs'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { readRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import { useMobileWorkerApprovals } from '../input/prompts/use-mobile-worker-approvals'
import { useMobilePairedServerAsks } from '../input/prompts/use-mobile-paired-server-asks'
import { useMobileWorkerDock } from '../input/tasks/use-mobile-worker-dock'
import type { MobileNativeChatController } from '../mobile-native-chat-controller-contract'
import type { StructuredAgentSessionHostSupport } from '../agent-session/mobile-structured-agent-session-host-support'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { useMobileNativeChatSession } from './use-mobile-native-chat-session'
import type { MobileComposerWriter } from '../composer/drafts/mobile-native-chat-draft-store'
import { useMobileStructuredAgentSession } from '../agent-session/use-mobile-structured-agent-session'
import { useMobileStructuredSessionStagedTargetSelection } from '../agent-session/use-mobile-structured-session-host-execution'
import { useMobileStructuredSessionCommands } from '../composer/commands/use-mobile-structured-session-commands'
import type { MobileNativeChatResolution } from './mobile-native-chat-eligibility'
import type { MobileNativeChatSendErrorReporter } from '../composer/delivery/use-mobile-native-chat-send-error'
import { useMobileNativeChatOnScreen } from './use-mobile-native-chat-on-screen'
import { useMobileTerminalClaudePromptSuggestion } from './use-mobile-terminal-claude-prompt-suggestion'
import { useOptionalRouteCapability } from '../../../worktree/execution-hosts/use-route-capability'
import { TERMINAL_CLAUDE_PROMPT_SUGGESTION_RUNTIME_CAPABILITY } from '../../../../../src/shared/terminal/runtime-policy/terminal-runtime-capabilities'

// Run both hooks in fixed order and starve the inactive lane’s identity so flips preserve cached transcripts.
export function useMobileNativeChatSessionLane({
  botChat,
  client,
  pairedHostClient,
  hostId,
  composerScopeKey,
  structured,
  resolution,
  sourceIdentity,
  hostSupport,
  hostAppVersion,
  clientAppVersion,
  appendComposerTextRef,
  enabled,
  activeHandle,
  connState,
  onSendError,
  onQueuedEditNotice,
  onActionResolved,
  itemLink
}: {
  botChat?: boolean
  itemLink?: MobileSessionItemLink
  client: RpcClient | null
  pairedHostClient: RpcClient | null
  hostId: string
  composerScopeKey?: string | null
  structured: boolean
  resolution: MobileNativeChatResolution | null
  sourceIdentity: Parameters<typeof useMobileNativeChatSession>[0]['sourceIdentity']
  hostSupport: StructuredAgentSessionHostSupport | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  // Defer Edit through the composer ref because drafts mount after this lane.
  appendComposerTextRef: { readonly current: (text: string) => boolean }
  enabled: boolean
  /** The pane a terminal-driven chat drives; absent where no pane on this phone does, as for a shared agent's chat. */
  activeHandle?: string | null
  connState: ConnectionState
  onQueuedEditNotice?: (message: string) => void
  onSendError: MobileNativeChatSendErrorReporter
  onActionResolved?: () => void
}): {
  structuredSession: ReturnType<typeof useMobileStructuredAgentSession>
  session: ReturnType<typeof useMobileNativeChatSession>
  sessionCommands: ReturnType<typeof useMobileStructuredSessionCommands>
  /** What the chat's controller shows from this lane as is. */
  controllerFields: Pick<
    MobileNativeChatController,
    | 'nativeChatSessionCommands'
    | 'nativeChatWorkerApprovals'
    | 'nativeChatWorkerDock'
    | 'nativeChatPromptSuggestion'
    | 'nativeChatRewindUnavailable'
    | 'nativeChatPickedTargetSelection'
  >
} {
  const appendComposerText: MobileComposerWriter = Object.assign(
    useCallback((text: string) => appendComposerTextRef.current(text), [appendComposerTextRef]),
    { captureOrigin: () => appendComposerTextRef.current }
  )
  const agent = resolution?.agent ?? null
  const sessionId = resolution?.sessionId ?? null
  const statusStagedTarget = useMobileStructuredSessionStagedTargetSelection({
    client,
    sessionId: structured ? sessionId : null,
    enabled: enabled && structured && connState === 'connected' && hostSupport?.statusFeed === true
  })
  const draftTarget = useMobileNativeChatDraftInputs(composerScopeKey ?? null, 'targetSelection')
  const staged =
    statusStagedTarget !== undefined
      ? statusStagedTarget
      : draftTarget?.pickedFromAgent === agent
        ? draftTarget
        : null
  const pickedAgent = useMemo(
    () =>
      structured && hostSupport?.pickedAgentCommands && staged && agent && staged.agent !== agent
        ? { agent: staged.agent, permissionMode: staged.permissionMode }
        : undefined,
    [agent, hostSupport?.pickedAgentCommands, staged, structured]
  )
  // One read serves both send-side ownership and the composer's `/` menu.
  const sessionCommands = useMobileStructuredSessionCommands({
    client,
    hostId,
    sessionId: structured ? sessionId : null,
    commandsOnRequest: hostSupport?.commandsOnRequest === true,
    enabled: enabled && connState === 'connected',
    pickedAgent
  })
  const bridgeSession = useMobileNativeChatSession({
    client,
    connected: connState === 'connected',
    sourceIdentity,
    agent: structured ? null : agent,
    sessionId: structured ? null : sessionId,
    transcriptPath: structured ? null : (resolution?.transcriptPath ?? null)
  })
  const resolvedHostAppVersion =
    hostAppVersion ?? (client ? (readRuntimeStatusProbe(client)?.appVersion ?? null) : null)
  const onScreen = useMobileNativeChatOnScreen(enabled)
  const structuredSession = useMobileStructuredAgentSession({
    botChat,
    itemLink,
    client,
    hostId,
    pairedHostClient,
    sessionId: structured ? sessionId : null,
    sourceIdentity,
    hostSupport,
    hostAppVersion: resolvedHostAppVersion,
    clientAppVersion: clientAppVersion ?? null,
    appendComposerText,
    composerScopeKey,
    enabled,
    // Holds are connection-scoped; dropping this on transport loss lets the hook
    // reacquire the provider without clearing the cached transcript.
    connected: connState === 'connected',
    agent: structured ? agent : null,
    sessionCommands: sessionCommands.commands,
    onCommandsChanged: sessionCommands.invalidate,
    onSendError,
    onQueuedEditNotice,
    // Asked only while this chat is on screen: the host samples Codex only for a reader, and starts
    // Claude with suggestions only when one is there. A change reopens the read, as a reconnect does.
    showsPromptSuggestions: onScreen,
    ...(onActionResolved ? { onActionResolved } : {})
  })
  // A coordinator's workers report to its session, on the host that runs them.
  const workerApprovals = useMobileWorkerApprovals({
    client,
    connState,
    // A terminal chat's id is its agent's own, never an Orca session a worker reports to.
    sessionId: structured ? sessionId : null,
    onAnswered: onActionResolved,
    onAnswerError: onSendError
  })
  const workerDock = useMobileWorkerDock({
    client,
    connState,
    sessionId: structured ? sessionId : null,
    presence: structured ? structuredSession.backgroundTasks.view.workerDock : undefined
  })
  // Asks from paired servers' agents wait in this agent's Home chat on its host.
  const pairedServerAsks = useMobilePairedServerAsks({
    client,
    connected: connState === 'connected',
    sessionId: structured ? sessionId : null,
    onAnswerError: onSendError
  })
  // A terminal-driven Claude chat's suggestion comes off its pane, followed only while the chat is on
  // screen: the host reads the pane's screen for each one.
  const terminalSuggests = useOptionalRouteCapability(
    TERMINAL_CLAUDE_PROMPT_SUGGESTION_RUNTIME_CAPABILITY
  )
  const terminalHandle = !structured && agent === 'claude' ? (activeHandle ?? null) : null
  const terminalSuggestion = useMobileTerminalClaudePromptSuggestion({
    client,
    handle: terminalHandle,
    scope: `${hostId}\0${terminalHandle}\0${sessionId}`,
    enabled: onScreen && connState === 'connected' && terminalSuggests
  })
  return {
    structuredSession,
    session: structured ? structuredSession.session : bridgeSession,
    sessionCommands,
    controllerFields: {
      nativeChatSessionCommands: sessionCommands,
      nativeChatWorkerApprovals: { ...workerApprovals, pairedServerAsks },
      nativeChatWorkerDock: workerDock,
      nativeChatPromptSuggestion: structured
        ? structuredSession.promptSuggestion
        : terminalSuggestion,
      nativeChatRewindUnavailable: structured ? structuredSession.rewindUnavailable : null,
      nativeChatPickedTargetSelection: structured
        ? structuredSession.harnessSwitch.pickedTargetSelection
        : undefined
    }
  }
}
