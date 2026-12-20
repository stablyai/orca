import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { observeLinearIssueRead } from '@/store/slices/linear/linear-issue-read-lifecycle'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import type { TaskPageLinearProjectCreationModel } from './use-task-page-linear-project-creation'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { linearCreateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useAppStore } from '@/store/index'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function useTaskPageLinearIssueCreation(model: TaskPageLinearProjectCreationModel) {
  const {
    settings,
    providerRuntimeContextKey,
    providerRuntimeContextKeyRef,
    linearTaskSourceContext,
    setSelectedLinearIssue,
    setLinearRefreshNonce,
    selectedLinearProject,
    newLinearIssueTitle,
    newLinearIssueBody,
    newLinearIssueBodyTouched,
    newLinearIssueSubmitting,
    newLinearIssueStateId,
    newLinearIssueStateTouched,
    newLinearIssueAssigneeId,
    newLinearIssuePriority,
    newLinearIssueProjectId,
    newLinearIssueLabelIds,
    newLinearIssueTargetTeam,
    captureNewLinearIssueDraft,
    completeNewLinearIssueDraft,
    beginNewLinearIssue,
    settleNewLinearIssue
  } = model
  const publication = useRef<{ release: () => void } | null>(null)
  const sourceSettings = linearTaskSourceContext ?? defaultScopeSource(settings)
  const scope = getLinearSourceScope(sourceSettings)
  const sourceKey = useAppStore(() => getLinearSourceScope(sourceSettings).contextKey)
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- Why: the full source/runtime and stable request explicitly delimit the create lifetime.
  const lifetime = useMemo(() => ({ live: false }), [sourceKey, model.linearSelectionRequest])
  const committed = useRef<{
    lifetime: typeof lifetime
    source: typeof sourceSettings
    scope: typeof scope
    selection: object
    select: typeof setSelectedLinearIssue
  } | null>(null)
  useLayoutEffect(() => {
    lifetime.live = true
    return () => {
      lifetime.live = false
      publication.current?.release()
      publication.current = null
    }
  }, [lifetime])
  useLayoutEffect(() => {
    committed.current = {
      lifetime,
      source: sourceSettings,
      scope,
      selection: model.linearSelectionRequest,
      select: setSelectedLinearIssue
    }
  })
  const handleCreateNewLinearIssue = useCallback(async (): Promise<void> => {
    if (!newLinearIssueTargetTeam) {
      return
    }
    const title = newLinearIssueTitle.trim()
    if (!title || newLinearIssueSubmitting) {
      return
    }
    if (
      selectedLinearProject &&
      newLinearIssueProjectId === selectedLinearProject.id &&
      newLinearIssueTargetTeam.workspaceId !== selectedLinearProject.workspaceId
    ) {
      toast.error(
        translate(
          'auto.components.TaskPage.1e1b2ad8f2',
          'Select a team from the project workspace before filing this issue.'
        )
      )
      return
    }
    const origin = committed.current
    if (!origin?.lifetime.live || !origin.scope.isCurrentRuntime()) {
      return
    }
    const isLive = () =>
      origin.lifetime.live &&
      committed.current?.lifetime === origin.lifetime &&
      committed.current.selection === origin.selection &&
      origin.scope.isCurrentRuntime()
    const attempt = {}
    const submitted = captureNewLinearIssueDraft()
    beginNewLinearIssue(attempt)
    const submitProviderRuntimeContextKey = providerRuntimeContextKey
    const initialSelection = origin.selection
    publication.current?.release()
    publication.current = null
    // Why: '' after typing opts out of the template; untouched and whitespace-only bodies omit so it applies.
    const description =
      newLinearIssueBody.trim() !== '' || (newLinearIssueBody === '' && newLinearIssueBodyTouched)
        ? newLinearIssueBody
        : undefined
    try {
      const result = await linearCreateIssue(origin.source, {
        teamId: newLinearIssueTargetTeam.id,
        title,
        ...(description !== undefined ? { description } : {}),
        workspaceId: newLinearIssueTargetTeam.workspaceId,
        ...(newLinearIssueStateTouched && newLinearIssueStateId
          ? { stateId: newLinearIssueStateId }
          : {}),
        ...(newLinearIssuePriority !== null ? { priority: newLinearIssuePriority } : {}),
        ...(newLinearIssueAssigneeId !== undefined ? { assigneeId: newLinearIssueAssigneeId } : {}),
        ...(newLinearIssueProjectId !== undefined ? { projectId: newLinearIssueProjectId } : {}),
        ...(newLinearIssueLabelIds.length > 0 ? { labelIds: newLinearIssueLabelIds } : {})
      }).catch((error: unknown) => ({
        ok: false as const,
        error: extractIpcErrorMessage(error, '')
      }))
      if (
        !origin.scope.isCurrentRuntime() ||
        submitProviderRuntimeContextKey !== providerRuntimeContextKeyRef.current
      ) {
        return
      }
      if (!result.ok) {
        toast.error(
          taskProviderErrorMessage(result) ||
            translate('auto.components.TaskPage.7437e340b4', 'Failed to create issue.')
        )
        return
      }
      toast.success(
        translate('auto.components.TaskPage.cb98f0350c', 'Created {{value0}}', {
          value0: result.identifier
        }),
        {
          action: result.url
            ? {
                label: translate('auto.components.TaskPage.9c57663908', 'View'),
                onClick: () => openAppHttpLink(result.url)
              }
            : undefined
        }
      )
      completeNewLinearIssueDraft(submitted)
      if (!isLive()) {
        return
      }
      setLinearRefreshNonce((n) => n + 1)
      useAppStore.getState().recordFeatureInteraction('linear-tasks')

      let release = () => {}
      const observation = { release: () => release() }
      publication.current = observation
      release = observeLinearIssueRead(
        useAppStore.getState().fetchLinearIssue(result.id, newLinearIssueTargetTeam.workspaceId, {
          scope: origin.scope,
          force: true
        }),
        isLive,
        (lease, view) => {
          if (view.kind === 'data' && view.data && isLive()) {
            origin.select(view.data, {
              allowOutsideList: true,
              expectedSelection: initialSelection,
              isCurrent: () => lease.commit(view, false, () => true)
            })
          }
        }
      )
      if (!isLive() || publication.current !== observation) {
        release()
      }
    } finally {
      settleNewLinearIssue(attempt)
    }
  }, [
    newLinearIssueBody,
    newLinearIssueBodyTouched,
    newLinearIssueSubmitting,
    newLinearIssueTargetTeam,
    newLinearIssueTitle,
    newLinearIssueStateId,
    newLinearIssueStateTouched,
    newLinearIssuePriority,
    newLinearIssueAssigneeId,
    newLinearIssueProjectId,
    newLinearIssueLabelIds,
    providerRuntimeContextKey,
    selectedLinearProject,
    providerRuntimeContextKeyRef,
    setLinearRefreshNonce,
    captureNewLinearIssueDraft,
    completeNewLinearIssueDraft,
    beginNewLinearIssue,
    settleNewLinearIssue
  ])
  const nextModel = Object.assign(model, { handleCreateNewLinearIssue })
  return nextModel
}
export type TaskPageLinearIssueCreationModel = ReturnType<typeof useTaskPageLinearIssueCreation>
