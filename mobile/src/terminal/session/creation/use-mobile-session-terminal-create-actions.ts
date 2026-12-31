import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'
import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import { sessionTabCreateTerminal } from '../../../session/tabs/mobile-session-tab-write-operations'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { createMobileSessionTerminalCreateFeedback } from './mobile-session-terminal-create-feedback'
import { buildTerminalSendParams } from '../../input-delivery/terminal-send-request'
import { terminalRecordsEqual } from '../inventory/mobile-terminal-records'
import type { MobileNewTabAgentOption } from '../../../session/agent-launch/mobile-new-tab-agent-options'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import {
  hostSupportsMobileChatFork,
  mobileChatForkCreateReplyMessage,
  mobileChatForkRequestFailureMessage
} from './mobile-chat-fork-create-feedback'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
import type { TerminalRecord as Terminal } from '../inventory/mobile-terminal-records'
import { useMobileTerminalCreateRouteOwner } from './use-mobile-terminal-create-route-owner'
import { launchMobileSessionQuickCommand } from '../../quick-commands/mobile-session-quick-command-launch'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import {
  requestMobileSessionTerminalCreate,
  type MobileSessionTerminalCreateOptions
} from './mobile-session-terminal-create-request'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { isAgentSessionHandleProvider } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  createMobileCustomStructuredAgentSession,
  createMobileStructuredAgentSession
} from '../../../session/native-chat/agent-session/mobile-structured-agent-session-launch'
import {
  launchesThroughHost,
  launchNewTabAgentThroughHost
} from '../../../session/agent-launch/new-tab-agent-host-launch'
import {
  launchedSelection,
  withLaunchReply,
  withoutUnansweredLaunch
} from '../../../session/tabs/pending-session-selection'
import { armCreatedSelection } from '../../../session/tabs/unlisted-created-tab'
import { showPendingTerminal } from './pending-terminal-tab'
import { clearPendingTerminalSelection } from '../streaming/mobile-terminal-stream-subscribe'
import { releaseTerminalCreateLock } from './terminal-create-lock'
import { hostViewModeForNewAgentTab } from '../../../storage/session-view-preferences'
import { placeCreatedSessionTab } from '#shared/workspace-layout/tab-groups/session-tab-placement'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { resolveHostAgentStartupShell } from '#shared/shell/launch/windows-terminal-shell'
import { SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

type CreateOutcome = 'created' | 'accepted' | 'busy' | 'unavailable' | 'reported-failure'

async function launchCustomChatInWorkspace(
  scope: MobileSessionTerminalCreateScope,
  args: {
    client: NonNullable<MobileSessionTerminalCreateScope['connection']['client']>
    agent: string
    agentLabel?: string
    clientMutationId: string
    reportCreateFailure: (reason: string) => void
    isCurrent: () => boolean
  }
): Promise<CreateOutcome> {
  const { activeSessionTabId, sessionTabsRef } = scope.tabState
  const { pendingSelectionRef } = scope.selection
  const activeTab = activeSessionTabId
    ? sessionTabsRef.current.find((tab) => tab.id === activeSessionTabId)
    : undefined
  const placementAfterTabId = activeTab?.type === 'terminal' ? activeTab.parentTabId : activeTab?.id
  const tabPlacement =
    placementAfterTabId &&
    scope.connection.hostCapabilities?.includes(
      AGENT_SESSION_CREATE_TAB_PLACEMENT_RUNTIME_CAPABILITY
    )
      ? { afterTabId: placementAfterTabId }
      : undefined
  pendingSelectionRef.current = launchedSelection(args.clientMutationId, {}, null)
  const structured = await createMobileCustomStructuredAgentSession(
    args.client,
    scope.route.worktreeId,
    args.agent,
    { agentLabel: args.agentLabel, tabPlacement }
  )
  if (structured.kind === 'created') {
    pendingSelectionRef.current = withLaunchReply(
      pendingSelectionRef.current,
      args.clientMutationId,
      { sessionId: structured.sessionId }
    )
    void scope.tabReconciliation.fetchSessionTabs()
    return 'accepted'
  }
  pendingSelectionRef.current = withoutUnansweredLaunch(
    pendingSelectionRef.current,
    args.clientMutationId
  )
  if (structured.kind === 'failed') {
    args.reportCreateFailure(structured.message)
    return 'reported-failure'
  }
  if (args.isCurrent()) {
    scope.creation.setCreateError(structured.message)
    triggerError()
    scope.feedback.showToast(structured.message, 1800)
  }
  return 'reported-failure'
}

export function useMobileSessionTerminalCreateActions(scope: MobileSessionTerminalCreateScope) {
  const { worktreeId } = scope.route
  const { client, hostCapabilities } = scope.connection
  const { setTerminals, terminalsRef } = scope.terminalState
  const { setSessionTabs, setActiveHandle, activeSessionTabId, setActiveSessionTabId } =
    scope.tabState
  const { setCreating, creatingTerminalRef, setCreateError } = scope.creation
  const { deviceTokenRef } = scope.connectionRefs
  const { activeHandleRef, activeSessionTabTypeRef, pendingSelectionRef } = scope.selection
  const { scheduleDelayedAction, showToast } = scope.feedback
  const { unsubscribeTerminal } = scope.subscriptions
  const { subscribeToTerminal } = scope.terminalSubscriber
  const { fetchSessionTabs } = scope.tabReconciliation
  const captureCreateOwner = useMobileTerminalCreateRouteOwner(scope)
  const hostUpdate = useHostUpdateToast()
  const gates = useOptionalHostProtocolGates()
  // The gates name the paired host's OS, which an SSH workspace's own machine may not share.
  const terminalHostPlatform =
    scope.workspace.worktreeHostId === LOCAL_EXECUTION_HOST_ID ? gates?.hostPlatform : undefined
  const terminalHostShell =
    scope.workspace.worktreeHostId === LOCAL_EXECUTION_HOST_ID
      ? resolveHostAgentStartupShell({
          platform: terminalHostPlatform,
          isRemote: true,
          hostTerminalWindowsShell: gates?.terminalWindowsShell
        })
      : undefined

  async function handleCreateTerminal(
    agent?: MobileNewTabAgentOption['agent'],
    options?: MobileSessionTerminalCreateOptions,
    nativeChatDefault?: boolean
  ): Promise<CreateOutcome | undefined> {
    const sourceFork = options?.sourceChatFork
    const sourceOutcome = (value: CreateOutcome): CreateOutcome | undefined =>
      sourceFork ? value : undefined
    const agentName = sourceFork ? formatAgentTypeLabel(sourceFork.agent) : ''
    const { isRouteCurrent, isCurrent } = captureCreateOwner(sourceFork?.sessionId)
    const { reportFork, reportCreateFailure } = createMobileSessionTerminalCreateFeedback({
      sourceFork,
      isCurrent,
      setCreateError,
      showToast,
      options
    })
    // A connected host without fork support for this agent is too old: the shared update line names it.
    if (client && sourceFork && !hostSupportsMobileChatFork(hostCapabilities, sourceFork.agent)) {
      reportFork(hostUpdate)
      return sourceOutcome('unavailable')
    }
    if (!client || (sourceFork && !isCurrent())) {
      reportFork(terminalCreateCopy.forkUnavailable(agentName))
      return sourceOutcome('unavailable')
    }
    if (creatingTerminalRef.current) {
      reportFork(terminalCreateCopy.forkBusy(agentName))
      return sourceOutcome('busy')
    }
    // Use a compact idempotency key so reconnect retries resolve the same terminal within schema length limits.
    const clientMutationId = `mobile-create:${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 10)}`
    creatingTerminalRef.current = clientMutationId

    setCreating(true)
    setCreateError('')
    const agentLabel = options?.agentLabel
    const endPendingTab = sourceFork
      ? null
      : showPendingTerminal(scope, clientMutationId, agent, agentLabel)
    triggerSelection()

    try {
      if (agent && !isTuiAgent(agent)) {
        const outcome = await launchCustomChatInWorkspace(scope, {
          client,
          agent,
          agentLabel,
          clientMutationId,
          reportCreateFailure,
          isCurrent
        })
        return sourceOutcome(outcome)
      }
      const builtInAgent = agent && isTuiAgent(agent) ? agent : undefined
      if (
        builtInAgent &&
        launchesThroughHost(options) &&
        (await launchNewTabAgentThroughHost({
          client,
          hostCapabilities,
          worktreeId,
          agent: builtInAgent,
          options,
          nativeChatDefault,
          lock: clientMutationId,
          activeSessionTabId,
          pendingSelectionRef,
          fetchSessionTabs,
          getSessionTabs: () => scope.tabState.sessionTabsRef.current,
          showToast,
          reportCreateFailure,
          setCreateError
        }))
      ) {
        return sourceOutcome('accepted')
      }
      // COMPAT(agent.launch.v2): older hosts keep the paths below; remove once hosts before v1.4.206 are refused.
      // Bare structured-provider launches follow host createSupport; prompted launches keep their startup semantics.
      if (isAgentSessionHandleProvider(builtInAgent) && options === undefined) {
        // Arm before requesting so later user tab picks supersede the launch.
        pendingSelectionRef.current = launchedSelection(clientMutationId, {}, null)
        const structured = await createMobileStructuredAgentSession(
          client,
          worktreeId,
          builtInAgent
        )
        if (structured.kind === 'created') {
          const reply = { sessionId: structured.sessionId }
          pendingSelectionRef.current = withLaunchReply(
            pendingSelectionRef.current,
            clientMutationId,
            reply
          )
          void fetchSessionTabs()
          return sourceOutcome('accepted')
        }
        if (structured.kind === 'unknown') {
          setCreateError(structured.message)
          triggerError()
          showToast(structured.message, 1800)
          return sourceOutcome('reported-failure')
        }
      }
      const afterTabId = activeSessionTabId ?? undefined
      const hostSupportsGroupedPlacement =
        hostCapabilities?.includes(SESSION_TABS_SPLIT_GROUP_PLACEMENT_RUNTIME_CAPABILITY) === true
      const response = await requestMobileSessionTerminalCreate({
        client,
        worktreeId,
        afterTabId,
        clientMutationId,
        agent: builtInAgent,
        options,
        shell: options?.shell,
        ...(sourceFork ? { sourceChatFork: { sessionId: sourceFork.sessionId } } : {}),
        viewMode:
          sourceFork || options?.terminalView
            ? undefined
            : await hostViewModeForNewAgentTab(builtInAgent)
      })
      if (!isCurrent()) {
        return sourceOutcome('accepted')
      }
      const forkMessage = sourceFork ? mobileChatForkCreateReplyMessage(agentName, response) : null
      if (forkMessage && !response.ok) {
        reportFork(forkMessage)
        return sourceOutcome('reported-failure')
      }
      // A refused ordinary create throws the host's message into the existing catch.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Preserve the established response shape at this boundary.
      const created = sessionTabCreateTerminal.interpret(response) as Extract<
        MobileSessionTab,
        { type: 'terminal' }
      >
      if (forkMessage) {
        reportFork(forkMessage)
      }
      options?.onTerminalTab?.(created.id)
      // Unsubscribe the old terminal to arm restoration of its desktop dimensions.
      const prev = activeHandleRef.current
      if (prev) {
        unsubscribeTerminal(prev)
      }
      if (sourceFork || options?.terminalView) {
        scope.nativeChat.nativeChatController.setTabView(created.id, 'terminal')
      }
      // Protect the new tab until host snapshots catch up or the pane can blank.
      armCreatedSelection(
        { pendingSelectionRef, sessionTabsRef: scope.tabState.sessionTabsRef },
        created,
        afterTabId
      )
      activeSessionTabTypeRef.current = 'terminal'
      setActiveSessionTabId(created.id)
      // Forks and older hosts need the host snapshot's order, including its pin partition.
      if (hostSupportsGroupedPlacement && !sourceFork) {
        setSessionTabs((prev) => {
          if (!isCurrent()) {
            return prev
          }
          if (prev.some((tab) => tab.id === created.id)) {
            return prev
          }
          return placeCreatedSessionTab(prev, { ...created, isActive: true }, afterTabId, {
            afterParentGroup: true
          })
        })
      }
      if (typeof created.terminal === 'string') {
        const createdHandle = created.terminal
        activeHandleRef.current = createdHandle
        setActiveHandle(createdHandle)
        setTerminals((prev) => {
          if (!isCurrent()) {
            return prev
          }
          const existing = prev.find((terminal) => terminal.handle === createdHandle)
          const createdTerminal: Terminal = {
            handle: createdHandle,
            title: created.title || existing?.title || terminalCreateCopy.terminalTitle(),
            terminalTheme: created.terminalTheme ?? existing?.terminalTheme,
            isActive: true
          }
          if (existing) {
            const next = prev.map((terminal) =>
              terminal.handle === createdHandle ? { ...terminal, ...createdTerminal } : terminal
            )
            terminalsRef.current = next
            return terminalRecordsEqual(prev, next) ? prev : next
          }
          const next = [...prev, createdTerminal]
          terminalsRef.current = next
          return next
        })
        subscribeToTerminal(createdHandle, { intent: 'user' })
        if (options?.initialPrompt?.trim()) {
          void client
            .sendRequest(
              'terminal.send',
              buildTerminalSendParams({
                terminal: createdHandle,
                text: options.initialPrompt,
                enter: options.enter !== false,
                deviceToken: deviceTokenRef.current
              })
            )
            .then((sendResponse) => {
              if (!sendResponse.ok) {
                throw new Error(sendResponse.error.message || terminalCreateCopy.sendNotesFailed())
              }
              const result = (sendResponse as RpcSuccess).result as {
                send?: { accepted?: boolean }
              }
              if (result.send?.accepted === false) {
                throw new Error(terminalCreateCopy.inputLocked())
              }
              showToast(options.successToast ?? terminalCreateCopy.notesSent())
              options.onPromptSent?.()
            })
            .catch((err) => {
              triggerError()
              showToast(
                options.errorToast ??
                  (err instanceof Error ? err.message : terminalCreateCopy.sendNotesError()),
                1800
              )
            })
        } else if (options?.successToast) {
          showToast(options.successToast)
        }
      } else {
        // Clear old pending handles when create returns none so WebView-ready cannot subscribe stale state.
        clearPendingTerminalSelection(scope, created.id)
        activeHandleRef.current = null
        setActiveHandle(null)
      }
      scheduleDelayedAction(() => {
        if (isCurrent()) {
          void fetchSessionTabs()
        }
      }, 500)
      return sourceOutcome('created')
    } catch (error) {
      if (sourceFork) {
        reportFork(mobileChatForkRequestFailureMessage(agentName, error))
        return sourceOutcome('reported-failure')
      }
      reportCreateFailure(error instanceof Error ? error.message : '')
      return sourceOutcome('reported-failure')
    } finally {
      if (isRouteCurrent()) {
        pendingSelectionRef.current = withoutUnansweredLaunch(
          pendingSelectionRef.current,
          clientMutationId
        )
        releaseTerminalCreateLock({ creatingTerminalRef, setCreating }, clientMutationId)
      }
      endPendingTab?.()
    }
  }

  return {
    handleCreateTerminal,
    launchQuickCommand: (command: TerminalQuickCommand) =>
      launchMobileSessionQuickCommand(
        scope,
        handleCreateTerminal,
        command,
        terminalHostPlatform,
        terminalHostShell
      )
  }
}
