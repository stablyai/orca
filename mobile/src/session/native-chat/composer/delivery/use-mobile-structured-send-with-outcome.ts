import { parseAgentSessionInteractionCommand } from '../../../../../../src/shared/agent-session/options/permissions/agent-session-interaction-mode'
import type { StructuredAgentSessionHostSupport } from '../../agent-session/mobile-structured-agent-session-host-support'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { mobileStructuredAgentSessionWorking } from '../../agent-session/mobile-structured-agent-session-working'
import { agentSessionVisibleFailureFacts } from '../../../../../../src/shared/agent-session/failures/agent-session-visible-failures'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { useMobileAgentHostScope } from '../../../../agents/mobile-agent-host-context'
import {
  hasLeadingSkill,
  type StructuredAgentSessionSendControl,
  type StructuredAgentSessionTargetSelection
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSkillRef } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { MAX_SKILL_REFS } from '../../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { nativeChatTextWithAttachmentPaths } from '../../../../../../src/shared/native-chat/attachments/native-chat-text-with-attachment-paths'
import {
  isStructuredAgentSessionGoalSetCommand,
  type StructuredAgentSessionComposerOptions
} from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import { structuredAgentSessionGoalObjective } from '../../../../../../src/shared/agent-session/view/structured-agent-session-goal-mode'
import { translate } from '../../../../i18n/mobile-i18n'
import type { AgentSessionSlashCommand } from '../../../../../../src/shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { structuredAgentSessionSendSwitchesAgent } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-delivery'
import { resolveMobileStructuredSendControl } from './mobile-structured-send-queue-rule'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type {
  MobileNativeChatSendIntent,
  MobileNativeChatSendOutcome
} from './mobile-native-chat-send'
import {
  dispatchMobileStructuredCommand,
  mobileStructuredCommandHolds,
  mobileStructuredCommandWaitsInLine
} from '../commands/mobile-structured-composer-command'
import type { MobileStructuredGoalCommands } from '../../input/tasks/use-mobile-structured-thread-goal'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import { sendMobileStructuredAgentSessionMessage } from '../../agent-session/mobile-structured-agent-session-send'
import type { MobileStructuredSends } from './use-mobile-structured-sends'
import type { MobileStructuredSendsOut } from './use-mobile-structured-stop-offer'
import { structuredSessionOperationId } from '../../agent-session/structured-session-operation-id'
import * as sendCopy from './use-mobile-native-chat-unconfirmed-sends'
import { timeoutForDeadline } from '../../agent-session/mobile-structured-agent-session-rpc'
import { reportMobileMessageTooLong } from './mobile-message-too-long'
import {
  mobileStructuredMessageText,
  prepareMobileStructuredSendBody,
  type StructuredMobileSendAttachment
} from './mobile-structured-send-body'

export type { StructuredMobileSendAttachment }

async function tryMobileStructuredHostGoal(args: {
  text: string
  sendAttachments: readonly StructuredMobileSendAttachment[]
  hasAttachments: boolean
  pickedSkill: boolean
  intent: MobileNativeChatSendIntent | undefined
  willSwitchAgent: boolean
  currentFence: number | null
  setGoalObjective: MobileStructuredGoalCommands['setGoalObjective']
}): Promise<
  | { kind: 'handled'; outcome: MobileNativeChatSendOutcome }
  | { kind: 'continue'; objective: string | null }
> {
  const {
    text,
    sendAttachments,
    hasAttachments,
    intent,
    willSwitchAgent,
    currentFence,
    setGoalObjective
  } = args
  // Goal mode: the host sets the objective, or an agent-owned goal takes it as its own /goal.
  const typedGoal =
    hasAttachments &&
    !args.pickedSkill &&
    Boolean(setGoalObjective) &&
    !intent?.message &&
    !willSwitchAgent &&
    currentFence !== null &&
    isStructuredAgentSessionGoalSetCommand(text)
  const objective = intent?.goal || typedGoal ? structuredAgentSessionGoalObjective(text) : null
  if (objective !== null && setGoalObjective) {
    const goalObjective = nativeChatTextWithAttachmentPaths(objective, sendAttachments, ' ').trim()
    if (goalObjective === '') {
      return { kind: 'handled', outcome: 'rejected' }
    }
    const goalOutcome = await setGoalObjective(goalObjective)
    if (goalOutcome === 'goalsDisabled') {
      intent?.onGoalsDisabled?.()
    }
    return { kind: 'handled', outcome: goalOutcome === 'accepted' ? 'accepted' : 'rejected' }
  }
  if (objective === '') {
    return { kind: 'handled', outcome: 'rejected' }
  }
  return { kind: 'continue', objective }
}

export function useMobileStructuredSendWithOutcome(args: {
  agent: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  queueCapable: boolean
  queueFollowUps: boolean
  commandsWait: boolean
  stateRef: { readonly current: StructuredAgentSessionState }
  stopping: boolean
  /** The host's queue sends next: commands that cannot wait in line read the chat as working. */
  queueSendsNext: boolean
  accept: MobileStructuredSends['accept']
  acknowledge: MobileStructuredSends['acknowledge']
  reject: MobileStructuredSends['reject']
  acknowledgeQueued: MobileStructuredSends['acknowledgeQueued']
  holdUnconfirmed: MobileStructuredSends['holdUnconfirmed']
  commandPending: { current: boolean }
  onClearSent: () => () => void
  /** This chat's message sends still out, which a command waits behind as on desktop. */
  sendsOut: MobileStructuredSendsOut
  controller: Pick<
    StructuredAgentSessionComposerOptions,
    | 'snapshot'
    | 'setOption'
    | 'invokeAction'
    | 'conversationCommands'
    | 'compactInstructions'
    | 'changeThreadGoal'
    | 'openMcpPanel'
  > &
    Pick<MobileStructuredGoalCommands, 'setGoalObjective'>
  sessionCommands?: readonly AgentSessionSlashCommand[]
  onSendError: MobileNativeChatSendErrorReporter
  // Older hosts accept neither per-chat model nor effort.
  /** The chat's own model and effort each send carries; absent for an older host, which takes neither. */
  sendSelection?: () => Pick<StructuredAgentSessionSendControl, 'options' | 'selection'>
  sendOptions?: () => Readonly<Record<string, string>> | undefined
  targetSelection?: StructuredAgentSessionTargetSelection
  preserveHostStagedTarget?: boolean
  hostSupport?: Pick<
    StructuredAgentSessionHostSupport,
    'sendBehindTurn' | 'sendSkills' | 'sendsWithoutFence' | 'switchProvider'
  > | null
}): (
  text: string,
  images?: string[],
  deadline?: number,
  attachments?: readonly StructuredMobileSendAttachment[],
  skills?: readonly AgentJournalSkillRef[],
  intent?: MobileNativeChatSendIntent
) => Promise<MobileNativeChatSendOutcome> {
  const hostUpdate = useHostUpdateToast().message
  const contextHost = useMobileAgentHostScope()
  const { client: originClient, sessionId: originSessionId } = args
  const argsRef = useRef(args)
  useLayoutEffect(() => {
    argsRef.current = args
  })
  return useCallback(
    async (
      text: string,
      images?: string[],
      deadline?: number,
      attachments?: readonly StructuredMobileSendAttachment[],
      pickedSkills?: readonly AgentJournalSkillRef[],
      intent?: MobileNativeChatSendIntent
    ): Promise<MobileNativeChatSendOutcome> => {
      const a = argsRef.current
      if (a.client !== originClient || a.sessionId !== originSessionId) {
        return 'rejected'
      }
      const { accept, acknowledge, acknowledgeQueued, reject, holdUnconfirmed } = a
      const { agent, client, enabled, onSendError } = a
      const { commandPending, commandsWait, controller, onClearSent, sendsOut, sessionCommands } = a
      const { queueSendsNext, sessionId, stateRef, stopping, hostSupport } = a
      const switchCapable = hostSupport?.switchProvider === true
      const fenceless = hostSupport?.sendsWithoutFence === true
      const currentFence = stateRef.current.fence
      if (!client || !sessionId || !enabled || (currentFence === null && !fenceless)) {
        // Connected with no fence, the chat itself is not loaded yet.
        const connected = client?.getState() === 'connected'
        onSendError(
          connected ? sendCopy.messageNotSentText() : sendCopy.messageNotSentDisconnectedText()
        )
        return 'rejected'
      }
      const explicitTarget = intent?.targetSelection ?? intent?.queued?.targetSelection
      if (
        !switchCapable &&
        explicitTarget &&
        structuredAgentSessionSendSwitchesAgent(explicitTarget.agent, agent ?? undefined)
      ) {
        onSendError(
          translate(
            'session.writeNotice.unsupported',
            'This needs a newer Orca on the computer running this chat. Update Orca there, then try again.'
          )
        )
        return 'rejected'
      }
      const willSwitchAgent =
        switchCapable &&
        !intent?.message &&
        structuredAgentSessionSendSwitchesAgent(
          (explicitTarget ?? a.targetSelection)?.agent,
          agent ?? undefined
        )
      const timeoutMs = timeoutForDeadline(deadline)
      if (timeoutMs === null || (attachments === undefined && (images?.length ?? 0) > 0)) {
        onSendError(sendCopy.messageNotSentText())
        return 'rejected'
      }
      const sendAttachments = attachments ?? []
      const hasAttachments = Boolean(sendAttachments.length || images?.length)
      const skills = hostSupport?.sendSkills ? (pickedSkills ?? []) : []
      const goal = await tryMobileStructuredHostGoal({
        pickedSkill: agent === 'codex' && hasLeadingSkill(text, pickedSkills ?? []),
        text,
        sendAttachments,
        hasAttachments,
        intent,
        willSwitchAgent,
        currentFence,
        setGoalObjective: controller.setGoalObjective
      })
      if (goal.kind === 'handled') {
        return goal.outcome
      }
      const { objective } = goal
      const fallback = skills.length ? [] : pickedSkills
      const messageText = mobileStructuredMessageText(agent, text, objective, fallback)
      const parsedInteraction =
        objective === null && !intent?.message && !willSwitchAgent && currentFence !== null
          ? parseAgentSessionInteractionCommand(agent ?? '', messageText)
          : null
      const pickedSkill = hasLeadingSkill(messageText, skills)
      const pickedModeSkill =
        parsedInteraction !== null &&
        (intent?.skillOrigin?.toLowerCase() === parsedInteraction.token ||
          // A rewound message brings back its skill files, not which one led it.
          pickedSkills?.some(
            (skill) => `/${skill.name}`.toLowerCase() === parsedInteraction.token
          ) === true)
      const interactionModePrefix =
        parsedInteraction?.prompt &&
        !pickedSkill &&
        !pickedModeSkill &&
        controller.snapshot.some((entry) => entry.id === 'interactionMode')
          ? parsedInteraction
          : null
      const dispatchCommand = (
        commandText: string,
        commandHasAttachments: boolean,
        fence: number,
        requireConfirmed?: boolean
      ) =>
        dispatchMobileStructuredCommand({
          text: commandText,
          hasAttachments: commandHasAttachments,
          client,
          sessionId,
          fence,
          pending: commandPending,
          controller: { agent: agent ?? undefined, ...controller, sessionCommands },
          agentName: agent
            ? mobileTuiAgentLabel(agent, client?.getHostScope?.() ?? contextHost)
            : undefined,
          holds: () =>
            mobileStructuredCommandHolds(stateRef.current, queueSendsNext, sendsOut.sending()),
          startFailures: () => agentSessionVisibleFailureFacts(stateRef.current.items),
          waitsInLine: (command) =>
            mobileStructuredCommandWaitsInLine(stateRef.current, command, commandsWait),
          onError: onSendError,
          onClearSent,
          timeoutMs,
          hostUpdate,
          ...(requireConfirmed ? { requireConfirmed } : {})
        })
      // A command needs the chat's fence; without one (its host away) the words go as a message.
      const commandOutcome =
        pickedSkill ||
        pickedModeSkill ||
        intent?.message ||
        willSwitchAgent ||
        currentFence === null ||
        interactionModePrefix
          ? null
          : await dispatchCommand(messageText, hasAttachments, currentFence)
      if (commandOutcome !== null) {
        return commandOutcome
      }
      if (interactionModePrefix && commandPending.current) {
        return 'rejected'
      }
      const prepared = prepareMobileStructuredSendBody(
        interactionModePrefix ? interactionModePrefix.prompt : messageText,
        attachments ?? [],
        skills
      )
      if (!prepared.ok) {
        if (prepared.reason === 'skill-limit') {
          onSendError(
            translate(
              'chat.sendError.skillFileLimit',
              'Message not sent. Keep at most {{max}} selected skill files and try again.',
              { max: MAX_SKILL_REFS }
            )
          )
        } else if (prepared.reason === 'too-large') {
          reportMobileMessageTooLong(onSendError)
        }
        return 'rejected'
      }
      const { wireText, imageAttachments, body } = prepared
      if (
        interactionModePrefix &&
        currentFence !== null &&
        (await dispatchCommand(interactionModePrefix.token, false, currentFence, true)) !==
          'accepted'
      ) {
        return 'rejected'
      }
      const sendControl = resolveMobileStructuredSendControl({
        ...a,
        switchCapable,
        behindTurnSupported: hostSupport?.sendBehindTurn === true,
        state: stateRef.current,
        alternate: intent?.alternate,
        isWorking: mobileStructuredAgentSessionWorking(stateRef.current) || queueSendsNext,
        isOrdinaryComposerSend: !intent?.usageLimitContinuationOfTurnItemId && !intent?.message,
        pinActiveAgent: Boolean(intent?.message),
        explicitTarget,
        stagedTarget: a.targetSelection,
        captureSelection: () => a.sendSelection?.() ?? { options: a.sendOptions?.() }
      })
      const send = {
        clientMessageId: intent?.clientMessageId ?? structuredSessionOperationId(),
        body,
        queuedAt: Date.now(),
        delivery: sendControl.delivery,
        targetAgent: sendControl.targetSelection?.agent,
        options: sendControl.options,
        selection: sendControl.selection,
        afterSequence: stateRef.current.cursor?.sequence,
        ...(stopping ? { sentWhileStopping: true as const } : {})
      }
      accept(send, images)
      intent?.onCreated?.(send.clientMessageId)
      const outcome = await sendsOut.trackSend(sendMobileStructuredAgentSessionMessage)({
        client,
        sessionId,
        expectedRuntimeFence: fenceless ? null : currentFence,
        text: wireText,
        attachments: imageAttachments,
        skills,
        ...sendControl,
        ...(intent?.usageLimitContinuationOfTurnItemId
          ? { usageLimitContinuationOfTurnItemId: intent.usageLimitContinuationOfTurnItemId }
          : {}),
        deadline,
        clientMessageId: send.clientMessageId,
        onAccepted: (cursor) => acknowledge(send.clientMessageId, cursor),
        onError: onSendError,
        hostUpdate
      })
      if (outcome === 'rejected') {
        reject(send.clientMessageId)
      } else if (outcome === 'queued') {
        acknowledgeQueued(send.clientMessageId)
      } else if (outcome === 'unknown') {
        holdUnconfirmed(send.clientMessageId, () => onSendError(sendCopy.unconfirmedSendMessage()))
      }
      return outcome
    },
    [contextHost, hostUpdate, originClient, originSessionId]
  )
}
