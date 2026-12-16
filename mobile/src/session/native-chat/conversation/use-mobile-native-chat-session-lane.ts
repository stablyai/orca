import { useCallback, useMemo, useRef } from 'react'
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
import {
  useMobileNativeChatSession,
  type MobileNativeChatSession
} from './use-mobile-native-chat-session'
import type { MobileComposerWriter } from '../composer/drafts/mobile-native-chat-draft-store'
import { useMobileStructuredAgentSession } from '../agent-session/use-mobile-structured-agent-session'
import { useMobileStructuredSessionStagedTargetSelection } from '../agent-session/use-mobile-structured-session-host-execution'
import { useMobileStructuredSessionCommands } from '../composer/commands/use-mobile-structured-session-commands'
import type { MobileNativeChatResolution } from './mobile-native-chat-eligibility'
import type { MobileNativeChatSendErrorReporter } from '../composer/delivery/use-mobile-native-chat-send-error'
import { useMobileNativeChatSubagentScope } from '../use-mobile-native-chat-subagent-scope'
import { structuredChatTranscriptIdentity } from '../transcript/persistence/mobile-native-chat-transcript-store'
import { sessionTabPaneKey } from '../../../../../src/shared/remote-runtime/session-graph/session-tab-pane-key'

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
  connState,
  onSendError,
  onQueuedEditNotice,
  onActionResolved,
  itemLink,
  activeSessionTab
}: {
  botChat?: boolean
  itemLink?: MobileSessionItemLink
  /** The tab this chat shows; names the pane a subagent sheet request is bound to. */
  activeSessionTab?: Parameters<typeof sessionTabPaneKey>[0]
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
    | 'nativeChatSubagents'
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
    subagentRows: true,
    agent: structured ? agent : null,
    sessionCommands: sessionCommands.commands,
    onCommandsChanged: sessionCommands.invalidate,
    onSendError,
    onQueuedEditNotice,
    showsPromptSuggestions: true,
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
  // The same identity the structured session reads its transcript under.
  const transcriptKey = structuredChatTranscriptIdentity(
    sourceIdentity ?? '',
    structured ? sessionId : null
  )
  const subagents = useMobileNativeChatSubagentScope({
    structured,
    rows: structured ? structuredSession.subagentRows : undefined,
    roster: structured ? structuredSession.subagentRoster : undefined,
    conversation: structured ? structuredSession.session.messages : bridgeSession.messages,
    paneKey: sessionTabPaneKey(activeSessionTab) ?? null,
    sessionKey: transcriptKey,
    epoch: structuredSession.journal.epoch,
    settled: useLiveReadSettled(transcriptKey, structuredSession.session),
    link: itemLink?.subagent,
    loadEarlier: structured ? loadEarlierNow(structuredSession.session) : undefined,
    historyFailed: structured && structuredSession.session.olderPages === 'failed'
  })
  // Asks from paired servers' agents wait in this agent's Home chat on its host.
  const pairedServerAsks = useMobilePairedServerAsks({
    client,
    connected: connState === 'connected',
    sessionId: structured ? sessionId : null,
    onAnswerError: onSendError
  })
  return {
    structuredSession,
    session: structured ? structuredSession.session : bridgeSession,
    sessionCommands,
    controllerFields: {
      nativeChatSessionCommands: sessionCommands,
      nativeChatWorkerApprovals: { ...workerApprovals, pairedServerAsks },
      nativeChatWorkerDock: workerDock,
      nativeChatPromptSuggestion: structured ? structuredSession.promptSuggestion : null,
      nativeChatRewindUnavailable: structured ? structuredSession.rewindUnavailable : null,
      nativeChatSubagents: subagents,
      nativeChatPickedTargetSelection: structured
        ? structuredSession.harnessSwitch.pickedTargetSelection
        : undefined
    }
  }
}

/** A ready read by this visit's own hold, with no older history left to load: only then can a
 *  child missing from the rows be called unavailable. A retained state is `ready` on the first
 *  render back, before its new read applies `loading`, so `ready` counts only after that. */
function useLiveReadSettled(
  sessionKey: string,
  session: Pick<MobileNativeChatSession, 'status' | 'transcriptLoading' | 'hasMore'>
): boolean {
  const read = useRef<{ key: string; loaded: boolean }>({ key: sessionKey, loaded: false })
  if (read.current.key !== sessionKey) {
    read.current = { key: sessionKey, loaded: false }
  }
  if (session.status === 'loading') {
    read.current.loaded = true
  } else if (session.status === 'idle') {
    // A disabled read starts over; a transient error keeps the mark, since its retry lands straight on ready.
    read.current.loaded = false
  }
  return (
    read.current.loaded &&
    session.status === 'ready' &&
    !session.transcriptLoading &&
    !session.hasMore
  )
}

/** The chat's older-page ask, while its read is ready and a page may be requested now. */
function loadEarlierNow(
  session: Pick<
    MobileNativeChatSession,
    'status' | 'transcriptLoading' | 'hasMore' | 'olderPages' | 'loadEarlier'
  >
): (() => void) | undefined {
  return session.status === 'ready' &&
    !session.transcriptLoading &&
    session.hasMore &&
    session.olderPages === 'idle'
    ? session.loadEarlier
    : undefined
}
