import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Loader2, Sparkles } from 'lucide-react'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { HISTORY_CLEAN_SIDECAR_PREDICTORS } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import {
  hasProjectMemberDecisionTaskSignal,
  type ProjectMemberDecisionResult
} from '#shared/project/member-selection/project-member-decision'
import type { ProjectMember } from '#shared/project/project-types'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export type ComposerMemberTaskContext = {
  workspaceName?: string
  branchName?: string
  note?: string
  workItemTitle?: string
  workItemSummary?: string
}

async function requestSuggestedProjectMembers(input: {
  form: string | null
  projectId: string
  anchorId: string | undefined
  gitMembers: readonly ProjectMember[]
  anchorRepoHostId: ExecutionHostId | null
  taskContext: ComposerMemberTaskContext | undefined
  signal: AbortSignal
  onDone: (result: ProjectMemberDecisionResult | null) => void
}): Promise<void> {
  const currentPrompt = (input.form ? readNativeChatComposerDraft(input.form).text : '').trim()
  const payload = {
    projectId: input.projectId,
    ...(input.anchorId ? { requiredMemberId: input.anchorId } : {}),
    candidateMemberIds: input.gitMembers.map((member) => member.id),
    ...(currentPrompt ? { prompt: currentPrompt } : {}),
    ...(input.taskContext?.workspaceName?.trim()
      ? { workspaceName: input.taskContext.workspaceName.trim() }
      : {}),
    ...(input.taskContext?.branchName?.trim()
      ? { branchName: input.taskContext.branchName.trim() }
      : {}),
    ...(input.taskContext?.note?.trim() ? { note: input.taskContext.note.trim() } : {}),
    ...(input.taskContext?.workItemTitle?.trim()
      ? { workItemTitle: input.taskContext.workItemTitle.trim() }
      : {}),
    ...(input.taskContext?.workItemSummary?.trim()
      ? { workItemSummary: input.taskContext.workItemSummary.trim() }
      : {})
  }

  let result: ProjectMemberDecisionResult | null = null
  try {
    const target =
      ipcOrRuntimeTargetForHostId(input.anchorRepoHostId) ?? ({ kind: 'local' } as const)
    result = await callRuntimeRpc(target, 'project.suggestMembers', payload, {
      signal: input.signal,
      abortableLocal: true,
      wake: true
    })
  } catch {
    result = null
  } finally {
    input.onDone(result)
  }
}

export function MemberAutoSelectButton({
  form,
  projectId,
  anchorId,
  gitMembers,
  anchorRepo,
  executionHostId,
  detectedAgentIds,
  disabledTuiAgents,
  taskContext,
  selectionRevision,
  onSelected
}: {
  form: string | null
  projectId: string
  anchorId: string | undefined
  gitMembers: readonly ProjectMember[]
  anchorRepo: Parameters<typeof getRepoExecutionHostId>[0] | undefined
  executionHostId?: ExecutionHostId | null
  detectedAgentIds?: Set<TuiAgent> | null
  disabledTuiAgents?: readonly TuiAgent[]
  taskContext?: ComposerMemberTaskContext
  selectionRevision?: number
  onSelected: (selectedGitMemberIds: string[], reason: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const [suggesting, setSuggesting] = useState(false)
  const activeRequestRef = useRef<{ controller: AbortController; revision: number } | null>(null)
  const latestRevisionRef = useRef(0)

  const subscribeDraftText = useCallback(
    (onStoreChange: () => void) =>
      form ? subscribeToNativeChatComposerDraft(form, onStoreChange) : () => {},
    [form]
  )
  const draftPromptText = useSyncExternalStore(
    subscribeDraftText,
    () => (form ? readNativeChatComposerDraft(form).text : ''),
    () => ''
  )

  const contextFingerprint = [
    projectId,
    anchorId ?? '',
    selectionRevision ?? 0,
    draftPromptText,
    taskContext?.workspaceName ?? '',
    taskContext?.branchName ?? '',
    taskContext?.note ?? '',
    taskContext?.workItemTitle ?? '',
    taskContext?.workItemSummary ?? ''
  ].join('\0')

  useEffect(() => {
    latestRevisionRef.current += 1
    activeRequestRef.current?.controller.abort()
  }, [contextFingerprint])

  useEffect(
    () => () => {
      latestRevisionRef.current += 1
      activeRequestRef.current?.controller.abort()
      activeRequestRef.current = null
    },
    []
  )

  const geminiEnvKey = settings?.agentDefaultEnv?.antigravity?.GEMINI_API_KEY?.trim()
  const hasAvailableDecisionModel = useMemo(() => {
    const hasGeminiApiKey =
      settings?.antigravityChatAuth?.method === 'gemini-api-key' || Boolean(geminiEnvKey)
    if (!detectedAgentIds && !hasGeminiApiKey) {
      return false
    }
    const disabled = disabledTuiAgents ?? settings?.disabledTuiAgents
    const predictor = settings?.nativeChatPromptSuggestionPredictor
    const candidates =
      predictor?.mode === 'agent'
        ? isTuiAgentEnabled(predictor.agentId, disabled)
          ? [predictor.agentId]
          : []
        : HISTORY_CLEAN_SIDECAR_PREDICTORS.filter((agentId) => isTuiAgentEnabled(agentId, disabled))
    return (
      (hasGeminiApiKey &&
        (!predictor || predictor.mode === 'auto' || predictor.agentId === 'antigravity')) ||
      Boolean(detectedAgentIds && candidates.some((agentId) => detectedAgentIds.has(agentId)))
    )
  }, [
    detectedAgentIds,
    disabledTuiAgents,
    geminiEnvKey,
    settings?.antigravityChatAuth?.method,
    settings?.disabledTuiAgents,
    settings?.nativeChatPromptSuggestionPredictor
  ])

  if (!hasAvailableDecisionModel) {
    return null
  }

  const hasTaskSignal = hasProjectMemberDecisionTaskSignal({
    prompt: draftPromptText,
    workspaceName: taskContext?.workspaceName,
    branchName: taskContext?.branchName,
    note: taskContext?.note,
    workItemTitle: taskContext?.workItemTitle,
    workItemSummary: taskContext?.workItemSummary
  })

  const handleClick = (): void => {
    if (!hasTaskSignal || suggesting) {
      return
    }
    activeRequestRef.current?.controller.abort()
    const controller = new AbortController()
    const revision = latestRevisionRef.current
    activeRequestRef.current = { controller, revision }
    setSuggesting(true)
    void requestSuggestedProjectMembers({
      form,
      projectId,
      anchorId,
      gitMembers,
      anchorRepoHostId: anchorRepo ? getRepoExecutionHostId(anchorRepo) : (executionHostId ?? null),
      taskContext,
      signal: controller.signal,
      onDone: (result) => {
        if (activeRequestRef.current?.controller === controller) {
          activeRequestRef.current = null
          setSuggesting(false)
        }
        if (controller.signal.aborted || latestRevisionRef.current !== revision) {
          return
        }
        if (!result || !result.available) {
          return
        }
        onSelected(result.selectedGitMemberIds, result.reason ?? null)
      }
    })
  }

  return (
    <div className="flex shrink-0 items-center pr-2">
      <Button
        type="button"
        variant="outline-muted"
        size="xs-compact"
        disabled={suggesting || !hasTaskSignal}
        title={
          hasTaskSignal
            ? t(
                'newWorkspace.memberBaseBranches.autoSelectTooltip',
                'Pick relevant repositories for this task'
              )
            : t(
                'newWorkspace.memberBaseBranches.autoSelectNeedsContext',
                'Add a task prompt, name, or note first'
              )
        }
        onClick={handleClick}
      >
        {suggesting ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
        <span>
          {suggesting
            ? t('newWorkspace.memberBaseBranches.autoSelecting', 'Selecting...')
            : t('newWorkspace.memberBaseBranches.autoSelect', 'Auto-select')}
        </span>
      </Button>
    </div>
  )
}
