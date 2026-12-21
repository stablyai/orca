/* oxlint-disable max-lines */
import { workContext } from '../../../persistant/observe'
import { withCollaborationHint } from '../../session/structured/delivery/persistant-collaboration'
import { openNativeChatAccountUsageModal } from '@/components/native-chat/usage/native-chat-account-usage-modal'
import { useNativeChatMcpTray } from '@/components/native-chat/mcp/use-native-chat-mcp-tray'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MCP_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { NativeChatWorkIntent } from './native-chat-work-intent'
import { dispatchStructuredAgentSessionComposerCommand } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'
import { localizeStructuredComposerOutcome } from '@/components/native-chat/composer/submit/structured-composer-command-error-text'
import {
  structuredAgentAcceptsImages,
  useHostStructuredAgent
} from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { NativeChatOptionPickerRequest } from '@/components/native-chat/session/options/controls/native-chat-option-picker-request'
import type { NativeChatHarnessSwitchControl } from '@/components/native-chat/session/options/structured/use-native-chat-harness-switch'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import type { NativeChatStructuredViewProps } from '@/components/native-chat/native-chat-view-types'
import type { useStructuredAgentSession } from '@/components/native-chat/session/structured/use-structured-agent-session'
import type { AgentSessionThreadGoalOutcome } from '../../../../../../shared/agent-session/failures/agent-session-write-failure'
import type { NativeChatPaneForks } from '@/components/native-chat/messages/actions/use-native-chat-fork'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentSessionThreadGoalChange } from '../../../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsPromptSuggestions } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'

function nativeChatSessionAttachmentNotReadyNotice(
  agent: AgentType,
  starting: boolean,
  t: Translate = translate
): string {
  const label = structuredAgentLabel(agent)
  return starting
    ? t(
        'components.native-chat.composer.sessionAttachmentsStarting',
        '{{agent}} chat is still opening. Wait for it to open, then attach the files again.',
        { agent: label }
      )
    : t(
        'components.native-chat.composer.sessionAttachmentsFailed',
        '{{agent}} chat could not open. Use Retry in the chat, then attach the files again.',
        { agent: label }
      )
}

export function nativeChatForkCommand(
  { fork, sideChat }: NativeChatPaneForks,
  isWorking: boolean,
  agent: AgentType
): NativeChatStructuredComposerTransport['fork'] {
  // Offered once the host and agent confirm they can fork, as the response action is enabled.
  if (fork?.support.kind !== 'known') {
    return undefined
  }
  return {
    run: () => {
      // Like `/btw`, a running reply forks through the newest finished one; refused, never deferred,
      // where there is none (a first reply, or an agent that forks only its latest turn).
      if (isWorking) {
        const throughItemId = sideChat?.finishedForkItemId
        if (throughItemId) {
          if (fork.pendingItemId !== null) {
            return translate('components.native-chat.fork.pending', 'Forking this chat…')
          }
          void fork.request(throughItemId)
          return null
        }
        return translate(
          'components.native-chat.fork.commandWorking',
          'Can’t fork while {{agent}} is replying. Run /fork again when it finishes.',
          { agent: structuredAgentLabel(agent) }
        )
      }
      const outcome = fork.forkLatest()
      return outcome === 'none'
        ? translate(
            'components.native-chat.fork.commandNothing',
            'There’s no response to fork yet.'
          )
        : outcome === 'pending'
          ? translate('components.native-chat.fork.pending', 'Forking this chat…')
          : null
    }
  }
}

export function useNativeChatStructuredComposerTransport(args: {
  props: Pick<
    NativeChatStructuredViewProps,
    'agent' | 'sessionId' | 'tabId' | 'target' | 'isVisible'
  >
  controller: ReturnType<typeof useStructuredAgentSession>
  /** The session's fork, run by `/fork` and `/btw`. */
  forks: NativeChatPaneForks
  /** Sends now, restarts a failed start with the message, or refuses while the chat starts. */
  sendThroughLaunch: (
    text: string,
    requiresSession: boolean,
    send: () => boolean | 'queued'
  ) => boolean | 'queued'
  starting: boolean
  transportEnabled: boolean
  worktreeId: string | undefined
  optionPickerRequest: NativeChatOptionPickerRequest | null
  setOptionPickerRequest: Dispatch<SetStateAction<NativeChatOptionPickerRequest | null>>
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  onError: NativeChatStructuredComposerTransport['onError']
  reveal: { revealLatest: () => void; captureRevealLatest: () => () => void }
  /** Host reason for refusing turns and holding Send. */
  sendBlockedReason?: string | null
}): NativeChatStructuredComposerTransport {
  const { props, controller, forks, sendThroughLaunch, starting, worktreeId, optionPickerRequest } =
    args
  const { setOptionPickerRequest, onError, harnessSwitch } = args
  const { revealLatest: onSubmitted, captureRevealLatest: captureAdmittedReveal } = args.reveal
  const { transportEnabled } = args
  const workIdRef = useRef<string | null>(null)
  const t = useTranslate()
  const sendBlockedReason =
    args.sendBlockedReason ??
    (controller.sendsHeld
      ? t('components.native-chat.composer.clearingHold', 'Clearing this chat…')
      : null)
  const hostAgent = useHostStructuredAgent(props.target, props.agent)
  const acceptsImages = structuredAgentAcceptsImages(
    hostAgent,
    props.agent,
    controller.acceptsImages
  )
  // The local runtime is this build; a paired host must say it answers agentSession.mcp.
  const remoteManagesMcp =
    useStructuredAgentSessionHostCapabilityState(
      props.target.kind === 'local' ? null : props.target,
      AGENT_SESSION_MCP_RUNTIME_CAPABILITY
    ) === 'supported'
  const managesMcp =
    hostAgent?.capabilities.mcpServers === true &&
    (props.target.kind === 'local' || remoteManagesMcp)
  const mcpTray = useNativeChatMcpTray(props.sessionId, props.isVisible)
  const { fork, sideChat } = forks
  // Turned off while one shows: the read restarts without asking, and this hides what it held.
  const showsPromptSuggestions = useAppStoreKey('settings', (settings) =>
    nativeChatShowsPromptSuggestions(settings)
  )
  return useMemo((): NativeChatStructuredComposerTransport => {
    const threadGoal = controller.threadGoal
    const mcpPanel = managesMcp
      ? { ...mcpTray, agent: props.agent, agentLabel: structuredAgentLabel(props.agent) }
      : undefined
    // A held host takes no turn; pausing or clearing a goal starts none.
    const changeThreadGoal = threadGoal?.hostChanges
      ? (change: AgentSessionThreadGoalChange): Promise<AgentSessionThreadGoalOutcome> =>
          sendBlockedReason === null ||
          change.kind === 'clear' ||
          (change.kind === 'status' && change.status === 'paused')
            ? threadGoal.change(change)
            : Promise.resolve('refused')
      : null
    return {
      accountUsage:
        controller.accountUsage === true
          ? {
              open: () =>
                openNativeChatAccountUsageModal({
                  provider: props.agent,
                  sessionId: props.sessionId,
                  target: props.target
                })
            }
          : undefined,
      mcpPanel,
      fork: nativeChatForkCommand({ fork, sideChat }, controller.isWorking, props.agent),
      capturePresentation: controller.capturePresentation,
      ...(worktreeId
        ? {
            collaborationHint: (text: string) =>
              withCollaborationHint(text, () => workContext(props.sessionId, text))
          }
        : {}),
      ...(sideChat ? { sideChat } : {}),
      send: (text, attachments, ...request) => {
        if (sendBlockedReason !== null) {
          return false
        }
        const requiresSession =
          attachments.length > 0 ||
          request[0]?.prepareAttachments !== undefined ||
          Boolean(request[0]?.skills?.length)
        if (starting && requiresSession) {
          onError(nativeChatSessionAttachmentNotReadyNotice(props.agent, true))
          return false
        }
        return sendThroughLaunch(text, requiresSession, () =>
          controller.send(
            text,
            attachments.map(({ path, connectionId }) => ({
              path,
              previewUri: path,
              ...(connectionId ? { connectionId } : {})
            })),
            ...request
          )
        )
      },
      dispatchCommand: (
        text: string,
        onSent?: () => void,
        options?: { requireConfirmed?: boolean }
      ) =>
        dispatchStructuredAgentSessionComposerCommand(
          text,
          {
            agent: props.agent,
            snapshot: controller.optionSnapshot,
            invokeAction: async (id) => {
              setOptionPickerRequest({ id, consume: () => setOptionPickerRequest(null) })
              return true
            },
            setOption: controller.setStructuredOption,
            sessionCommands: controller.sessionCommands,
            conversationCommands: controller.conversationCommands,
            compactInstructions: controller.compactInstructions,
            runConversationCommand: controller.runConversationCommand,
            ...(changeThreadGoal
              ? {
                  changeThreadGoal: async (change: AgentSessionThreadGoalChange) =>
                    (await changeThreadGoal(change)) === 'accepted'
                }
              : {}),
            ...(mcpPanel ? { openMcpPanel: mcpPanel.open } : {})
          },
          onSent,
          options
        ).then(localizeStructuredComposerOutcome),
      ...(changeThreadGoal
        ? {
            threadGoal: {
              setObjective: (objective: string) => changeThreadGoal({ kind: 'set', objective })
            }
          }
        : {}),
      sendOut: controller.sendOut,
      sendFollowUp: controller.sendFollowUp,
      steerInterrupts: controller.queuedMessages.steerInterrupts === true,
      ...(sendBlockedReason !== null ? { sendBlockedReason } : {}),
      optionsSurface: controller.optionSurface,
      conversationCommands: controller.conversationCommands,
      compactInstructions: controller.compactInstructions,
      optionSnapshot: controller.optionSnapshot,
      optionPickerRequest,
      ...(harnessSwitch ? { harnessSwitch } : {}),
      sessionCommands: controller.sessionCommands,
      refreshCommands: controller.refreshCommands,
      setCommandsMenuOpen: controller.setCommandsMenuOpen,
      commandsChecking: controller.commandsChecking,
      acceptsImages,
      contextUsage: controller.contextUsage,
      promptSuggestion: showsPromptSuggestions ? controller.promptSuggestion : null,
      worktreeId,
      onError,
      onSubmitted,
      captureAdmittedReveal,
      runtime: props.target.kind === 'local' ? 'local' : 'remote',
      sessionId: props.sessionId,
      runtimeEnvironmentId:
        props.target.kind === 'local' ? null : (props.target.environmentId ?? null),
      onWorkIntent: (intent: NativeChatWorkIntent) => {
        if (workIdRef.current || intent.kind !== 'execute') {
          return
        }
        void callRuntimeRpc<{ work: { id: string } | null }>(
          props.target,
          'orchestration.persistant.workGet',
          { sessionId: props.sessionId },
          { background: true, skipCompatibilityCheck: true }
        )
          .then((existing) => {
            if (existing.work) {
              return existing
            }
            return callRuntimeRpc<{ work: { id: string } }>(
              props.target,
              'orchestration.persistant.workCreate',
              {
                project: null,
                sessionId: props.sessionId,
                title: intent.title,
                objective: intent.objective,
                acceptance: 'Keep the result inspectable and report blockers or decisions.',
                authority:
                  'Execute within the user-approved task scope. Ask before irreversible actions.'
              },
              { background: true, skipCompatibilityCheck: true }
            )
          })
          .then((result) => {
            if (result.work) {
              workIdRef.current = result.work.id
            }
          })
          .catch(() => undefined)
      },
      ...(!transportEnabled
        ? {
            sessionPending: true,
            sessionPendingNotice: nativeChatSessionAttachmentNotReadyNotice(props.agent, starting)
          }
        : {})
    }
  }, [
    acceptsImages,
    controller,
    managesMcp,
    mcpTray,
    fork,
    sideChat,
    worktreeId,
    onError,
    onSubmitted,
    captureAdmittedReveal,
    harnessSwitch,
    optionPickerRequest,
    props.agent,
    props.sessionId,
    props.target,
    sendBlockedReason,
    sendThroughLaunch,
    setOptionPickerRequest,
    showsPromptSuggestions,
    starting,
    transportEnabled
  ])
}
