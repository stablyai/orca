import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { getStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { QuickLaunchAgentMenuItems } from '@/components/agent/launch-menu/AgentMenuItems'
import { DropdownMenuLabel, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { activeAgentNotesSendFailureMessage } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'
import { sendMessageToAgent } from '@/lib/agent-session/messaging/agent-message-send'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget,
  type PromptForAgent
} from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { agentKindForAgentType } from '@/lib/agent-status/aggregation/worktree-agent-status'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useNow } from '@/lib/window-activity/use-now'
import type { LaunchSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { CrossWindowNotesSendTarget } from '#shared/window-ownership/window-ownership-contracts'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { addQuoteToAgent } from '@/components/native-chat/selection-quotes/native-chat-workspace-selection'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { CrossWorkspaceNotesDiffMetadata } from '@/lib/agent-session/messaging/cross-workspace-notes-context'
import {
  findParentBotAndHome,
  type ParentBotNotesSendTarget,
  type SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import { workspaceOrcaHostId } from '@/lib/agent-session/messaging/parent-bot-source-workspace'
import { AgentRowTargetMenuItem, AgentTargetMenuItem } from './ReviewNotesAgentTargetMenuItem'
import { ReviewNotesBotFamilyMenuItems } from './ReviewNotesBotFamilyMenuItems'
import {
  dispatchNotesToParentBot,
  dispatchNotesToSiblingTarget,
  sourceAgentLabels
} from './review-notes-bot-family-send'
import type { OrderedSendTarget } from './review-notes-send-target-order'
import { executeReviewNotesSend, type ReviewNotesSendOutcome } from './review-notes-send-delivery'
import { useCrossWindowNotesSendTargets, useNotesSendTargets } from './use-notes-send-targets'
import React, { useCallback, useMemo } from 'react'

const NO_ANCESTOR_FOLDERS: readonly FolderWorkspace[] = []

export function ReviewNotesSendMenuContent({
  worktreeId,
  groupId,
  prompt,
  imagePaths,
  diffContext,
  promptForAgent,
  placement,
  promptDelivery = 'submit-after-ready',
  launchSource: source,
  canSendPrompt,
  onPromptDelivered,
  onPromptHandedOff,
  onUnconfirmed,
  mode = 'send'
}: {
  worktreeId: string
  groupId: string
  prompt: string
  /** Optional local/host image paths (e.g. browser annotation screenshots) for structured/bot chats. */
  imagePaths?: readonly string[]
  /** Optional diff review metadata preserved when sending outside the current workspace. */
  diffContext?: CrossWorkspaceNotesDiffMetadata | null
  promptForAgent?: PromptForAgent
  /** The other workspace showing these notes, whose agents get their own spelling of the paths. */
  placement?: { workspaceId: string; prompt: string; takesNewAgents: boolean } | null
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
  const launchSource = source ?? 'notes_send'
  const newAgent = placement?.takesNewAgents ? placement : { workspaceId: worktreeId, prompt }
  const memberReason = useWorkspaceMemberReason(newAgent.workspaceId)
  const hasPrompt = prompt.trim().length > 0
  const botsEnabled = useBotsEnabled()

  const viewActive = useAppStateViewActive()
  const now = useNow(30_000, viewActive)
  const orderedSendTargets = useNotesSendTargets(worktreeId)
  const crossWindowSendTargets = useCrossWindowNotesSendTargets(worktreeId)
  const worktree = useAppStoreFields(
    [
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath',
      'folderWorkspaces',
      'projectGroups',
      'repos',
      'worktreesByRepo'
    ],
    useShallow((state) => {
      const row = selectKnownWorktreeById(state, worktreeId)
      return row
        ? {
            id: row.id,
            hostId: row.hostId,
            runtimeOwnerEnvironmentId: row.runtimeOwnerEnvironmentId
          }
        : null
    })
  )
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const ancestorFolders = useAppStoreFields(
    [
      'worktreesByRepo',
      'worktreeLineageById',
      'crossStoreLineageByStoreKey',
      'ownLineageInstallationId',
      'removedRuntimeEnvironmentIds',
      'pendingSidebarParents',
      'workspaceLineageByChildKey',
      'folderWorkspaces'
    ],
    (state) =>
      mode === 'send' && botsEnabled && worktree
        ? (selectFolderAncestorsByIdentity(state, runtimeStatuses).get(
            getWorktreeHostIdentity(worktree)
          ) ?? NO_ANCESTOR_FOLDERS)
        : NO_ANCESTOR_FOLDERS
  )
  const bots = useBots(ancestorFolders.length > 0)
  const parentBotAndHome = useMemo(
    () => (ancestorFolders.length > 0 ? findParentBotAndHome(ancestorFolders, bots) : null),
    [ancestorFolders, bots]
  )

  const runNotesSend = useCallback(
    (
      send: () => Promise<ReviewNotesSendOutcome>,
      onSent: () => void,
      options: { explicitTarget?: boolean; structured?: boolean } = {}
    ) => {
      executeReviewNotesSend({
        send,
        onSent,
        onPromptHandedOff,
        onUnconfirmed,
        labels: {
          sending: t(
            'auto.components.editor.ReviewNotesSendMenuContent.50f7e753ea',
            'Sending notes...'
          ),
          sent: t('auto.components.editor.ReviewNotesSendMenuContent.bb9c69a0c9', 'Notes sent.')
        },
        options
      })
    },
    [onPromptHandedOff, onUnconfirmed, t]
  )

  const sendToAgentTarget = (
    target: NotesSendAgentTarget,
    workspaceId: string,
    targetPrompt: string
  ): void => {
    if (!targetPrompt.trim() || target.status !== 'eligible') {
      return
    }

    const currentEligibility = resolveCurrentSendTargetEligibility(target, workspaceId)
    if (currentEligibility.status !== 'eligible') {
      toast.message(currentEligibility.disabledReason)
      return
    }
    if (mode === 'add-to-chat') {
      void addQuoteToAgent(workspaceId, target.messageTarget, targetPrompt).then((result) => {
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
    const sourceHostId = worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID
    runNotesSend(
      () =>
        sendMessageToAgent({
          worktreeId: workspaceId,
          prompt: targetPrompt,
          imagePaths,
          sourceHostId,
          target: target.messageTarget
        }),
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
      imagePaths,
      sourceHostId: worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID,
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

  const crossWorkspaceSendContext = () => ({
    worktreeId,
    prompt,
    imagePaths,
    diffContext,
    sourceHostId: worktree?.hostId ?? LOCAL_EXECUTION_HOST_ID,
    sourceAgents: sourceAgentLabels(orderedSendTargets.map(({ target }) => target)),
    launchSource,
    canSendPrompt,
    onPromptDelivered,
    runNotesSend
  })

  const sendToParentBot = (target: ParentBotNotesSendTarget): void =>
    dispatchNotesToParentBot(target, crossWorkspaceSendContext())

  const sendToSiblingTarget = (target: SiblingNotesSendAgentTarget): void =>
    dispatchNotesToSiblingTarget(
      target,
      crossWorkspaceSendContext(),
      resolveCurrentSendTargetEligibility
    )

  const hasCurrentTargets =
    orderedSendTargets.length > 0 || crossWindowSendTargets.length > 0 || Boolean(placement)
  const showCurrentSectionHeader = hasCurrentTargets || !parentBotAndHome

  return (
    <>
      {showCurrentSectionHeader ? (
        <DropdownMenuLabel>
          {mode === 'add-to-chat'
            ? t('components.native-chat.addSelectionToChat', 'Add to Chat')
            : t('auto.components.editor.ReviewNotesSendMenuContent.03378aea75', 'Send notes to')}
        </DropdownMenuLabel>
      ) : null}
      {placement ? (
        <WorkspaceSendTargets
          workspaceId={placement.workspaceId}
          prompt={placement.prompt}
          now={now}
          onSend={sendToAgentTarget}
          onSendCrossWindow={sendToCrossWindowAgentTarget}
        />
      ) : null}
      <OrderedSendTargetItems
        targets={orderedSendTargets}
        crossWindowTargets={crossWindowSendTargets}
        workspaceId={worktreeId}
        prompt={prompt}
        now={now}
        onSend={(target, workspaceId) =>
          sendToAgentTarget(target, workspaceId, promptForAgent?.(target) ?? prompt)
        }
        onSendCrossWindow={(target, workspaceId) =>
          sendToCrossWindowAgentTarget(target, workspaceId, promptForAgent?.(target) ?? prompt)
        }
      />
      {mode === 'send' && parentBotAndHome ? (
        <ReviewNotesBotFamilyMenuItems
          bot={parentBotAndHome.bot}
          home={parentBotAndHome.home}
          sourceWorktreeId={worktreeId}
          sourceWorktreeHostId={worktree?.hostId}
          sourceOrcaHostId={workspaceOrcaHostId(worktree)}
          hasCurrentTargets={hasCurrentTargets}
          hasPrompt={hasPrompt}
          onSendToParentBot={sendToParentBot}
          onSendToSibling={sendToSiblingTarget}
        />
      ) : null}
      {memberReason ? null : (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {t('auto.components.editor.ReviewNotesSendMenuContent.a49800405b', 'New agent')}
          </DropdownMenuLabel>
          <QuickLaunchAgentMenuItems
            worktreeId={newAgent.workspaceId}
            groupId={groupId}
            onFocusTerminal={focusTerminalTabSurface}
            prompt={newAgent.prompt}
            promptDelivery={mode === 'add-to-chat' ? 'draft' : promptDelivery}
            launchSource={launchSource}
            sendingReviewNotes={mode === 'send' && source === 'notes_send' && !!onPromptHandedOff}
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

type SendTargetItemsProps = {
  workspaceId: string
  prompt: string
  now: number
  onSend: (target: NotesSendAgentTarget, workspaceId: string, prompt: string) => void
  onSendCrossWindow: (
    target: CrossWindowNotesSendTarget,
    workspaceId: string,
    prompt: string
  ) => void
}

function OrderedSendTargetItems({
  targets,
  crossWindowTargets,
  workspaceId,
  prompt,
  now,
  onSend,
  onSendCrossWindow
}: SendTargetItemsProps & {
  targets: readonly OrderedSendTarget[]
  crossWindowTargets: readonly CrossWindowNotesSendTarget[]
}): React.JSX.Element[] {
  const localPaneKeys = new Set(targets.map(({ target }) => target.paneKey))
  const localItems = targets.map(({ target, agent }) => {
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
  const crossWindowItems = crossWindowTargets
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
  return [...localItems, ...crossWindowItems]
}

function WorkspaceSendTargets(props: SendTargetItemsProps): React.JSX.Element {
  const targets = useNotesSendTargets(props.workspaceId)
  const crossWindowTargets = useCrossWindowNotesSendTargets(props.workspaceId)
  return (
    <OrderedSendTargetItems {...props} targets={targets} crossWindowTargets={crossWindowTargets} />
  )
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
