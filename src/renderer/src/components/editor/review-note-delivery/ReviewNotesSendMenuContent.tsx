import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { getStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { QuickLaunchAgentMenuItems } from '@/components/agent/launch-menu/AgentMenuItems'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import {
  activeAgentNotesSendFailureMessage,
  type ActiveAgentNotesSendResult
} from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'
import { sendMessageToAgent } from '@/lib/agent-session/messaging/agent-message-send'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget
} from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { agentKindForAgentType } from '@/lib/agent-status/aggregation/worktree-agent-status'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useNow } from '@/lib/window-activity/use-now'
import type { DashboardAgentRow as DashboardAgentRowData } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { getAgentRowPrimaryText } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { agentRowDisplayDotState } from '../../../../../shared/agent-row-dot-state'
import type { AgentDotState } from '#shared/agent-dot-state'
import type { CrossWindowNotesSendTarget } from '#shared/window-ownership/window-ownership-contracts'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { addQuoteToAgent } from '@/components/native-chat/selection-quotes/native-chat-workspace-selection'
import React, { useCallback } from 'react'
import { useCrossWindowNotesSendTargets, useNotesSendTargets } from './use-notes-send-targets'

export function ReviewNotesSendMenuContent({
  worktreeId,
  groupId,
  prompt,
  placement,
  promptDelivery = 'submit-after-ready',
  launchSource = 'notes_send',
  canSendPrompt,
  onPromptDelivered,
  onPromptHandedOff,
  onUnconfirmed,
  mode = 'send'
}: {
  worktreeId: string
  groupId: string
  prompt: string
  /** The other workspace showing these notes, whose agents get their own spelling of the paths. */
  placement?: { workspaceId: string; prompt: string } | null
  /** 'add-to-chat' puts the prompt where the picked or new agent takes input, never sending it. */
  mode?: 'send' | 'add-to-chat'
  promptDelivery?: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchSource?: LaunchSource
  canSendPrompt?: () => boolean
  onPromptDelivered?: () => void
  /** Given each send's own result the moment its prompt is handed to an agent. */
  onPromptHandedOff?: (delivered: Promise<unknown>) => void
  onUnconfirmed?: (toastId?: string | number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const memberReason = useWorkspaceMemberReason(worktreeId)
  const hasPrompt = prompt.trim().length > 0

  const viewActive = useAppStateViewActive()
  const now = useNow(30_000, viewActive)

  const runNotesSend = useCallback(
    (
      send: () => Promise<{
        status: ActiveAgentNotesSendResult['status']
        code?: string
        disabledReason?: string
      }>,
      onSent: () => void,
      options: { explicitTarget?: boolean; structured?: boolean } = {}
    ) => {
      // Settle the loading toast in place: immediate sends can resolve before Sonner mounts, racing a separate dismissal.
      const pending = toast.loading(
        t('auto.components.editor.ReviewNotesSendMenuContent.50f7e753ea', 'Sending notes...')
      )

      const sending = Promise.resolve()
        .then(send)
        .then((result) => {
          if (result.status === 'sent') {
            onSent()
            toast.success(
              t('auto.components.editor.ReviewNotesSendMenuContent.bb9c69a0c9', 'Notes sent.'),
              { id: pending }
            )
            return
          }

          if (options.structured && result.status === 'unconfirmed') {
            const notify = onUnconfirmed ?? toast.dismiss
            notify(pending)
            return
          }

          // Use a typed toast update; toast.message preserves the loading spinner.
          toast.info(
            result.disabledReason ??
              activeAgentNotesSendFailureMessage(result.status, {
                explicitTarget: options.explicitTarget,
                code: result.code
              }),
            { id: pending }
          )
        })
        .catch(() => {
          console.error('Failed to send notes:', { code: 'runtime-unverifiable' })
          toast.error(
            activeAgentNotesSendFailureMessage('status-unavailable', {
              explicitTarget: options.explicitTarget,
              code: 'runtime-unverifiable'
            }),
            { id: pending }
          )
        })
      onPromptHandedOff?.(sending)
    },
    [onPromptHandedOff, onUnconfirmed, t]
  )

  const sendToAgentTarget = (
    target: NotesSendAgentTarget,
    workspaceId: string,
    prompt: string
  ): void => {
    if (!prompt.trim() || target.status !== 'eligible') {
      return
    }

    const currentEligibility = resolveCurrentSendTargetEligibility(target, workspaceId)
    if (currentEligibility.status !== 'eligible') {
      toast.message(currentEligibility.disabledReason)
      return
    }
    if (mode === 'add-to-chat') {
      void addQuoteToAgent(workspaceId, target.messageTarget, prompt).then((result) => {
        if (result.status !== 'sent') {
          toast.info(
            activeAgentNotesSendFailureMessage(result.status, {
              explicitTarget: true,
              subject: 'selection'
            })
          )
        }
      })
      return
    }

    if (canSendPrompt && !canSendPrompt()) {
      return
    }
    runNotesSend(
      () => sendMessageToAgent({ worktreeId: workspaceId, prompt, target: target.messageTarget }),
      () => {
        onPromptDelivered?.()
        track('agent_prompt_sent', {
          agent_kind: agentKindForAgentType(target.agentType),
          launch_source: launchSource,
          request_kind: 'followup'
        })
      },
      { explicitTarget: true, structured: target.messageTarget.kind === 'structured-session' }
    )
  }

  const sendToCrossWindowAgentTarget = (
    target: CrossWindowNotesSendTarget,
    workspaceId: string,
    prompt: string
  ): void => {
    const sendAcrossWindows = window.api?.ownership?.sendNotesToAgent
    if (!sendAcrossWindows || !prompt.trim() || target.status !== 'eligible') {
      return
    }
    const hostId = getExecutionHostIdForWorktree(useAppStore.getState(), workspaceId)
    const request = {
      windowKey: target.windowKey,
      workspace: { hostId, workspaceKey: workspaceId },
      paneKey: target.paneKey,
      target: target.messageTarget,
      prompt,
      mode
    } as const
    if (mode === 'add-to-chat') {
      void sendAcrossWindows(request).then((result) => {
        if (result.status !== 'sent') {
          toast.info(
            result.disabledReason ??
              activeAgentNotesSendFailureMessage(result.status, {
                explicitTarget: true,
                subject: 'selection'
              })
          )
        }
      })
      return
    }
    if (canSendPrompt && !canSendPrompt()) {
      return
    }
    runNotesSend(
      () => sendAcrossWindows(request),
      () => {
        onPromptDelivered?.()
        track('agent_prompt_sent', {
          agent_kind: agentKindForAgentType(target.agentType),
          launch_source: launchSource,
          request_kind: 'followup'
        })
      },
      { explicitTarget: true, structured: target.messageTarget.kind === 'structured-session' }
    )
  }

  return (
    <>
      <DropdownMenuLabel>
        {mode === 'add-to-chat'
          ? t('components.native-chat.addSelectionToChat', 'Add to Chat')
          : t('auto.components.editor.ReviewNotesSendMenuContent.03378aea75', 'Send notes to')}
      </DropdownMenuLabel>
      {placement ? (
        <WorkspaceSendTargets
          {...placement}
          now={now}
          onSend={sendToAgentTarget}
          onSendCrossWindow={sendToCrossWindowAgentTarget}
        />
      ) : null}
      <WorkspaceSendTargets
        workspaceId={worktreeId}
        prompt={prompt}
        now={now}
        onSend={sendToAgentTarget}
        onSendCrossWindow={sendToCrossWindowAgentTarget}
      />
      {memberReason ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {t('auto.components.editor.ReviewNotesSendMenuContent.a49800405b', 'New agent')}
          </DropdownMenuLabel>
          <QuickLaunchAgentMenuItems
            worktreeId={worktreeId}
            groupId={groupId}
            onFocusTerminal={focusTerminalTabSurface}
            prompt={prompt}
            promptDelivery={mode === 'add-to-chat' ? 'draft' : promptDelivery}
            launchSource={launchSource}
            canSendPrompt={canSendPrompt}
            onPromptDelivered={onPromptDelivered}
            onPromptDeliveryUnconfirmed={onUnconfirmed}
            onPromptHandedOff={onPromptHandedOff}
            disabled={!hasPrompt}
          />
        </>
      )}
    </>
  )
}

function WorkspaceSendTargets({
  workspaceId,
  prompt,
  now,
  onSend,
  onSendCrossWindow
}: {
  workspaceId: string
  prompt: string
  now: number
  onSend: (target: NotesSendAgentTarget, workspaceId: string, prompt: string) => void
  onSendCrossWindow: (
    target: CrossWindowNotesSendTarget,
    workspaceId: string,
    prompt: string
  ) => void
}): React.JSX.Element[] {
  const localTargets = useNotesSendTargets(workspaceId)
  const crossWindowTargets = useCrossWindowNotesSendTargets(workspaceId)
  const localPaneKeys = new Set(localTargets.map(({ target }) => target.paneKey))
  const localItems = localTargets.map(({ target, agent }) => {
    const itemProps = {
      target,
      now,
      disabled: !prompt.trim() || target.status !== 'eligible',
      onSend: (picked: NotesSendAgentTarget) => onSend(picked, workspaceId, prompt)
    }
    return agent ? (
      <AgentRowTargetMenuItem key={target.paneKey} {...itemProps} agent={agent} />
    ) : (
      <AgentTargetMenuItem key={target.paneKey} {...itemProps} agent={null} name="" />
    )
  })
  const remoteItems = crossWindowTargets
    .filter((target) => !localPaneKeys.has(target.paneKey))
    .map((target) => (
      <AgentTargetMenuItem
        key={`${target.windowKey}:${target.paneKey}`}
        target={target}
        agent={null}
        name={target.name}
        dotStateOverride={target.dotState}
        timestampMsOverride={target.timestampMs}
        now={now}
        disabled={!prompt.trim() || target.status !== 'eligible'}
        onSend={() => onSendCrossWindow(target, workspaceId, prompt)}
      />
    ))
  return [...localItems, ...remoteItems]
}

function resolveCurrentSendTargetEligibility(
  target: NotesSendAgentTarget,
  worktreeId: string
): { status: 'eligible' } | { status: 'disabled'; disabledReason: string } {
  const goneReason =
    target.messageTarget.kind === 'terminal'
      ? translate(
          'auto.components.editor.ReviewNotesSendMenu.terminalGone',
          'Terminal is no longer available'
        )
      : translate('auto.components.editor.ReviewNotesSendMenu.chatGone', 'Chat is no longer open')
  const state = useAppStore.getState()
  const currentTarget = deriveNotesSendAgentTargets(
    state,
    worktreeId,
    getStructuredChatTabNames()
  ).find((candidate) => candidate.paneKey === target.paneKey)
  if (currentTarget) {
    return currentTarget.status === 'eligible'
      ? { status: 'eligible' }
      : {
          status: 'disabled',
          disabledReason: currentTarget.disabledReason
            ? agentSendDisabledReasonLabel(currentTarget.disabledReason)
            : goneReason
        }
  }

  return { status: 'disabled', disabledReason: goneReason }
}

type AgentTargetMenuItemProps = {
  target: NotesSendAgentTarget
  agent: DashboardAgentRowData | null
  now: number
  disabled: boolean
  onSend: (target: NotesSendAgentTarget) => void
}

function AgentRowTargetMenuItem(
  props: AgentTargetMenuItemProps & { agent: DashboardAgentRowData }
): React.JSX.Element {
  const conversationName = useAgentRowConversationName(props.agent)
  // Same name as the agent's sidebar row, so same-type agents stay distinguishable.
  const name = conversationName ?? getAgentRowPrimaryText(props.agent.entry)
  return <AgentTargetMenuItem {...props} name={name} />
}

function AgentTargetMenuItem({
  target,
  agent,
  name,
  dotStateOverride,
  timestampMsOverride,
  now,
  disabled,
  onSend
}: AgentTargetMenuItemProps & {
  name: string
  dotStateOverride?: AgentDotState
  timestampMsOverride?: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const tabTitle = target.tabTitle.trim()
  const typeLabel = formatAgentTypeLabel(target.agentType ?? agent?.agentType)
  const state = dotStateOverride ?? (agent ? agentRowDisplayDotState(agent) : 'idle')
  const timeAgo =
    timestampMsOverride !== undefined
      ? timestampMsOverride !== null
        ? formatTimeAgo(timestampMsOverride, now, t)
        : null
      : agent
        ? formatAgentRelativeTime(agent, now, t)
        : null
  const disabledReason =
    target.status === 'disabled' && target.disabledReason
      ? agentSendDisabledReasonLabel(target.disabledReason, t)
      : undefined
  const secondaryParts = [
    ...(name ? [typeLabel] : []),
    agentStateLabel(state),
    ...(timeAgo ? [timeAgo] : []),
    // Why: unnamed rows keep the raw tab title as their only differentiator.
    ...(!name && tabTitle ? [tabTitle] : [])
  ]
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => onSend(target)}
      // Match dashboard tooltips for disabled reasons; otherwise show the full, possibly truncated, name.
      title={disabledReason ?? (name || undefined)}
      className="min-w-[240px] gap-2 rounded-[7px] px-2 py-1.5 text-[12px] leading-5 font-medium"
    >
      {/* Why: the ancestor's actionable disabled reason must win on every hit area. */}
      <AgentStateDot
        state={state}
        size="sm"
        className="shrink-0"
        title={disabledReason ? null : undefined}
      />
      <AgentTypeIcon agentType={target.agentType ?? agent?.agentType} size={14} />
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">{name || typeLabel}</span>
        <span className="truncate text-[11px] font-normal text-muted-foreground">
          {secondaryParts.join(' · ')}
        </span>
      </span>
    </DropdownMenuItem>
  )
}

function formatAgentRelativeTime(
  agent: DashboardAgentRowData,
  now: number,
  t?: Translate
): string | null {
  const doneAt = lastEnteredDoneAt(agent)
  if (doneAt !== null) {
    return `${formatTimeAgo(doneAt, now, t)}`
  }
  const startedAt = agent.startedAt > 0 ? agent.startedAt : agent.entry.stateStartedAt
  return startedAt > 0 ? `${formatTimeAgo(startedAt, now, t)}` : null
}

function formatTimeAgo(ts: number, now: number, t: Translate = translate): string {
  const delta = now - ts
  if (delta < 60_000) {
    return t('auto.components.editor.ReviewNotesSendMenu.justNow', 'just now')
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return t('auto.components.editor.ReviewNotesSendMenu.minutesAgo', '{{minutes}}m ago', {
      minutes
    })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t('auto.components.editor.ReviewNotesSendMenu.hoursAgo', '{{hours}}h ago', {
      hours
    })
  }
  return t('auto.components.editor.ReviewNotesSendMenu.daysAgo', '{{days}}d ago', {
    days: Math.floor(hours / 24)
  })
}
