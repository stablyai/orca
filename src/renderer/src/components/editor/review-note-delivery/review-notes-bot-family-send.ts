import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { LaunchSource } from '#shared/telemetry/schemas/telemetry-property-schemas'
import { track } from '@/diagnostics/telemetry/telemetry'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { sendMessageToAgent } from '@/lib/agent-session/messaging/agent-message-send'
import {
  formatCrossWorkspaceNotesPrompt,
  type CrossWorkspaceNotesDiffMetadata,
  type CrossWorkspaceNotesItemMetadata
} from '@/lib/agent-session/messaging/cross-workspace-notes-context'
import type {
  ParentBotNotesSendTarget,
  SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import type { NotesSendAgentTarget } from '@/lib/agent-session/messaging/notes-send-agent-targets'
import type { ActiveAgentNotesSendResult } from '@/lib/agent-session/messaging/terminal/active-agent-note-send-result'
import { agentKindForAgentType } from '@/lib/agent-status/aggregation/worktree-agent-status'
import { readBots } from '@/lib/bot-catalog'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store/index'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'

type RunNotesSend = (
  send: () => Promise<ActiveAgentNotesSendResult>,
  onSent: () => void,
  options?: { explicitTarget?: boolean; structured?: boolean }
) => void

export type CrossWorkspaceSendContext = {
  worktreeId: string
  prompt: string
  imagePaths?: readonly string[]
  diffContext?: CrossWorkspaceNotesDiffMetadata | null
  sourceHostId: ExecutionHostId
  sourceAgents: readonly string[]
  launchSource: LaunchSource
  canSendPrompt?: () => boolean
  onPromptDelivered?: () => void
  runNotesSend: RunNotesSend
}

function buildCrossWorkspacePrompt(
  ctx: CrossWorkspaceSendContext,
  targetHostId: ExecutionHostId,
  linkedItem: CrossWorkspaceNotesItemMetadata | null
): string {
  const state = useAppStore.getState()
  const sourceRow = selectKnownWorktreeById(state, ctx.worktreeId, ctx.sourceHostId)
  const sourceHostId = sourceRow?.hostId ?? ctx.sourceHostId
  const isFolderWorkspace = parseWorkspaceKey(ctx.worktreeId)?.type === 'folder'
  const repoName =
    !isFolderWorkspace && sourceRow?.repoId
      ? (state.repos.find((repo) => repo.id === sourceRow.repoId)?.displayName ?? null)
      : null
  const crossHost = sourceHostId !== targetHostId
  const hostLabel = crossHost ? selectExecutionHostDisplayLabel(state, sourceHostId) : null
  const hasImages = (ctx.imagePaths?.length ?? 0) > 0
  const unattachedRemoteImages = hasImages && crossHost && sourceHostId !== LOCAL_EXECUTION_HOST_ID
  return formatCrossWorkspaceNotesPrompt(ctx.prompt, {
    worktreeId: ctx.worktreeId,
    workspaceName: sourceRow?.displayName || ctx.worktreeId,
    workspacePath: sourceRow?.path ?? null,
    repoName,
    branch: sourceRow?.branch ?? null,
    baseRef: sourceRow?.baseRef ?? null,
    isFolderWorkspace,
    hostLabel,
    crossHost,
    sourceAgents: ctx.sourceAgents,
    botItem: linkedItem,
    diff: ctx.diffContext ?? null,
    unattachedRemoteImages
  })
}

export function sourceAgentLabels(targets: readonly NotesSendAgentTarget[]): string[] {
  return targets
    .map((target) => target.tabTitle.trim() || formatAgentTypeLabel(target.agentType))
    .filter(Boolean)
}

export function dispatchNotesToParentBot(
  target: ParentBotNotesSendTarget,
  ctx: CrossWorkspaceSendContext
): void {
  if (!ctx.prompt.trim() || target.status !== 'eligible') {
    return
  }
  if (readBotHostState(target.bot.hostId) === 'offline') {
    toast.message(agentSendDisabledReasonLabel('Bot host is offline'))
    return
  }
  const latestBot = readBots().find(
    (entry) => entry.id === target.bot.id && entry.hostId === target.bot.hostId
  )
  if (latestBot?.paused) {
    toast.message(agentSendDisabledReasonLabel('Bot is paused'))
    return
  }
  if (ctx.canSendPrompt && !ctx.canSendPrompt()) {
    return
  }
  const wrappedPrompt = buildCrossWorkspacePrompt(
    ctx,
    target.bot.hostId,
    target.linkedItem
      ? {
          number: target.linkedItem.number,
          title: target.linkedItem.title,
          status: target.linkedItem.status
        }
      : null
  )
  ctx.runNotesSend(
    () =>
      sendMessageToAgent({
        worktreeId: ctx.worktreeId,
        prompt: wrappedPrompt,
        noteContent: ctx.prompt,
        imagePaths: ctx.imagePaths,
        sourceHostId: ctx.sourceHostId,
        target: {
          kind: 'bot-chat',
          botId: target.bot.id,
          hostId: target.bot.hostId,
          sessionId: target.sessionId,
          worktreeId: target.targetWorktreeId
        }
      }),
    () => {
      ctx.onPromptDelivered?.()
      track('agent_prompt_sent', {
        agent_kind: agentKindForAgentType(target.bot.agent),
        launch_source: ctx.launchSource,
        request_kind: 'followup'
      })
    },
    { explicitTarget: true, structured: true }
  )
}

export function dispatchNotesToSiblingTarget(
  target: SiblingNotesSendAgentTarget,
  ctx: CrossWorkspaceSendContext,
  checkEligibility: (
    target: NotesSendAgentTarget,
    worktreeId: string
  ) => { status: 'eligible' } | { status: 'disabled'; disabledReason: string }
): void {
  if (!ctx.prompt.trim() || target.status !== 'eligible') {
    return
  }
  const currentEligibility = checkEligibility(target, target.targetWorktreeId)
  if (currentEligibility.status !== 'eligible') {
    toast.message(currentEligibility.disabledReason)
    return
  }
  if (ctx.canSendPrompt && !ctx.canSendPrompt()) {
    return
  }
  const targetHostId = target.targetHostId ?? LOCAL_EXECUTION_HOST_ID
  const wrappedPrompt = buildCrossWorkspacePrompt(ctx, targetHostId, null)
  ctx.runNotesSend(
    () =>
      sendMessageToAgent({
        worktreeId: ctx.worktreeId,
        prompt: wrappedPrompt,
        noteContent: ctx.prompt,
        imagePaths: ctx.imagePaths,
        sourceHostId: ctx.sourceHostId,
        target: target.messageTarget
      }),
    () => {
      ctx.onPromptDelivered?.()
      track('agent_prompt_sent', {
        agent_kind: agentKindForAgentType(target.agentType),
        launch_source: ctx.launchSource,
        request_kind: 'followup'
      })
    },
    { explicitTarget: true, structured: target.messageTarget.kind === 'structured-session' }
  )
}
