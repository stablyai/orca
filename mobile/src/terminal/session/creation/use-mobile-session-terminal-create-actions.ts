import { useRef } from 'react'
import type { MobileSessionTerminalCreateScope } from './mobile-session-terminal-create-scope'
import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import { sessionTabCreateTerminal } from '../../../session/tabs/mobile-session-tab-write-operations'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'
import { terminalCreateCopy } from './mobile-session-terminal-create-copy'
import { useOptionalHostProtocolGates } from '../../../components/host-connection/host-protocol-gates-context'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { createMobileSessionTerminalCreateFeedback } from './mobile-session-terminal-create-feedback'
import { buildTerminalSendParams } from '../../input-delivery/terminal-send-request'
import type { MobileNewTabAgentOption } from '../../../session/agent-launch/mobile-new-tab-agent-options'
import { formatMobileAgentTypeLabel } from '../../../agents/mobile-tui-agents'
import {
  hostSupportsMobileChatFork,
  mobileChatForkCreateReplyMessage,
  mobileChatForkRequestFailureMessage
} from './mobile-chat-fork-create-feedback'
import type { MobileSessionTab } from '../../../session/tabs/mobile-session-tabs'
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
import { findLostCreatedTerminals } from './lost-created-terminal'
import { openCreatedTerminal } from './open-created-terminal'
import { showPendingTerminal } from './pending-terminal-tab'
import { releaseTerminalCreateLock } from './terminal-create-lock'
import { hostViewModeForNewAgentTab } from '../../../storage/session-view-preferences'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { TERMINAL_HIDDEN } from '#shared/terminal/input/terminal-question'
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

function notifyCreatedTerminalTab(
  options: MobileSessionTerminalCreateOptions | undefined,
  tab: MobileSessionTab
): void {
  options?.onTerminalTab?.(tab.id, tab.type === 'terminal' ? tab.terminal : undefined)
}

export function useMobileSessionTerminalCreateActions(scope: MobileSessionTerminalCreateScope) {
  const { worktreeId } = scope.route
  const { client, hostCapabilities } = scope.connection
  const { activeSessionTabId, tabSwitchSeqRef } = scope.tabState
  const { setCreating, creatingTerminalRef, setCreateError } = scope.creation
  const { deviceTokenRef } = scope.connectionRefs
  const { pendingSelectionRef } = scope.selection
  const { scheduleDelayedAction, showToast } = scope.feedback
  const { fetchSessionTabs } = scope.tabReconciliation
  const captureCreateOwner = useMobileTerminalCreateRouteOwner(scope)
  const latestCreateRef = useRef('')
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
    const agentName = sourceFork
      ? formatMobileAgentTypeLabel(sourceFork.agent, client?.getHostScope?.())
      : ''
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

    latestCreateRef.current = clientMutationId
    const switchSeq = tabSwitchSeqRef.current
    const sentAt = Date.now()
    const openBefore = new Set(scope.tabState.sessionTabsRef.current.map((tab) => tab.id))

    setCreating(true)
    setCreateError('')
    const agentLabel = options?.agentLabel
    const endPendingTab = showPendingTerminal(
      scope,
      clientMutationId,
      agent ?? sourceFork?.agent,
      agentLabel
    )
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
      notifyCreatedTerminalTab(options, created)
      if (sourceFork || options?.terminalView) {
        scope.nativeChat.nativeChatController.setTabView(created.id, 'terminal')
      }
      // Another tab opened while this one was being made stays in front, and keeps what is typed.
      if (tabSwitchSeqRef.current === switchSeq) {
        openCreatedTerminal(scope, created, {
          afterTabId,
          // Forks and older hosts need the host snapshot's order, including its pin partition.
          placeInStrip: hostSupportsGroupedPlacement && !sourceFork,
          isCurrent
        })
      }
      const createdHandle = created.terminal
      if (typeof createdHandle === 'string') {
        if (options?.initialPrompt?.trim()) {
          void client
            .sendRequest('terminal.send', {
              ...buildTerminalSendParams({
                terminal: createdHandle,
                text: options.typedPrompt ?? options.initialPrompt,
                enter: options.enter !== false,
                deviceToken: deviceTokenRef.current
              }),
              interactivePromptSeen: null,
              screenQuestionSeen: TERMINAL_HIDDEN
            })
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
      // The request is over, so New tab works again while the phone looks for what it made.
      const replaced = () => latestCreateRef.current !== clientMutationId
      releaseTerminalCreateLock({ creatingTerminalRef, setCreating }, clientMutationId)
      // A prompt still to be typed into it would be lost, so that one is reported.
      const made = options?.initialPrompt
        ? []
        : await findLostCreatedTerminals(scope, {
            error,
            sentAt,
            openBefore,
            isCurrent: () => isCurrent() && !replaced()
          })
      // Asked again meanwhile: what is listed now may be the newer one, which speaks for itself.
      if (replaced()) {
        return sourceOutcome('created')
      }
      if (made[0]) {
        if (!isCurrent()) {
          return sourceOutcome('accepted')
        }
        if (made.length === 1) {
          notifyCreatedTerminalTab(options, made[0])
          if (tabSwitchSeqRef.current === switchSeq) {
            scope.selection.switchSessionTabRef.current?.(made[0])
          }
        }
        return sourceOutcome('created')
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
      endPendingTab()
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
