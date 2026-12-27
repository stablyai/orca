import React, { useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import * as VisuallyHidden from 'radix-ui/visually-hidden'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  jiraGetIssueForTarget,
  jiraUpdateIssueForTarget
} from '@/runtime/jira/runtime-jira-detail-client'
import type { JiraIssue, JiraMutationResult } from '../../../../../../shared/jira/jira-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../../../../shared/work-items/task-source-context'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import { JiraIssueMetadataBar, JiraIssueWorkspaceHeader } from './jira-issue-workspace-chrome'
import { JiraIssueCommentComposer, JiraIssueWorkspaceContent } from './jira-issue-workspace-content'
import { useJiraIssueWorkspaceActions } from './jira-issue-workspace-actions'
import { getJiraReadIdentity } from '@/store/slices/jira/jira-read-coordination'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { getEnvironmentRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { editedJiraIssueFields } from './jira-issue-workspace-hydration'
import { enqueueJiraIssueMutation, jiraIssueRequestScope } from './jira-issue-mutation-queue'
import { useJiraIssueMutationState } from './use-jira-issue-mutation-state'
import { useJiraIssueWorkspaceData } from './use-jira-issue-workspace-data'
import { useJiraIssueCommentSubmission } from './use-jira-issue-comment-submission'
import { appStoreActions } from '@/store/actions'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
type JiraIssueWorkspaceProps = {
  issue: JiraIssue | null
  onUse: (issue: JiraIssue) => void
  onClose: () => void
  sourceContext?: TaskSourceContext | null
}

function JiraIssueWorkspaceSaveGuards({
  requestKey,
  titleDraft,
  handleSaveTitle
}: {
  requestKey: string | null
  titleDraft: string
  handleSaveTitle: () => Promise<void>
}): null {
  useSaveOnClose(handleSaveTitle)
  useSaveBeforeWindowClose(`${requestKey}\0${titleDraft}`, async () => {
    await handleSaveTitle()
  })
  return null
}

export default function JiraIssueWorkspace({
  issue,
  onUse,
  onClose,
  sourceContext
}: JiraIssueWorkspaceProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const owner = useMemo(
    () => (sourceContext ? taskSourceRuntimeTarget(sourceContext) : defaultScopeHost(settings)),
    [settings, sourceContext]
  )
  const runtimeContextKey = getEnvironmentRuntimeContextKey(runtimeTargetEnvironmentId(owner))
  const mutationContextKey = getJiraReadIdentity(settings, sourceContext).contextKey
  const patchJiraIssue = appStoreActions.patchJiraIssue
  const requestKey = jiraIssueRequestScope(issue, sourceContext, settings)
  const {
    comments,
    setComments,
    commentsLoading,
    commentsError,
    loadComments,
    transitions,
    transitionsLoading,
    transitionsError,
    loadTransitions,
    editedFieldsRef,
    fullIssue,
    issueLoading,
    labelsDraft,
    labelsSource,
    loadedRequestKeyRef,
    optimisticCommentsRef,
    pendingField,
    priorities,
    requestIdRef,
    setFullIssue,
    setLabelsDraft,
    setLabelsSource,
    setPendingField,
    setTitleDraft,
    titleDraft,
    unsentComment
  } = useJiraIssueWorkspaceData({ issue, owner, requestKey })
  const displayed = fullIssue ?? issue
  const siteId = displayed?.siteId ?? undefined
  const metadataKey = JSON.stringify([
    sourceContext ? getTaskSourceCacheScope(sourceContext) : owner,
    siteId,
    displayed?.key
  ])
  const handleSubmitComment = useJiraIssueCommentSubmission({
    displayed,
    loadedRequestKeyRef,
    optimisticCommentsRef,
    owner,
    setComments,
    unsentComment
  })
  useJiraIssueMutationState({
    scope: requestKey,
    issue,
    displayed,
    editedFieldsRef,
    setFullIssue,
    setTitleDraft,
    setLabelsDraft,
    setLabelsSource,
    onStatusSettled: () => displayed && void loadTransitions(displayed, requestIdRef.current),
    onCommentsChanged: () => displayed && void loadComments(displayed, requestIdRef.current)
  })
  const mutateIssue = useCallback(
    async (
      field: string,
      updates: Parameters<typeof jiraUpdateIssueForTarget>[2],
      optimistic?: Partial<JiraIssue>
    ): Promise<JiraMutationResult> => {
      if (!displayed || pendingField || !requestKey) {
        return {
          ok: false,
          error: translate(
            'components.JiraIssueWorkspace.pendingChange',
            'Another issue change is in progress.'
          )
        }
      }
      setPendingField(field)
      const previous = displayed
      const requestId = requestIdRef.current
      for (const editable of optimistic ? editedJiraIssueFields(optimistic) : []) {
        editedFieldsRef.current.add(editable)
      }
      try {
        await enqueueJiraIssueMutation({
          scope: requestKey,
          previous,
          optimistic: optimistic ?? {},
          commentsChanged: Boolean(updates.transitionComment?.trim()),
          update: () => jiraUpdateIssueForTarget(owner, previous.key, updates, siteId),
          refresh: () => jiraGetIssueForTarget(owner, previous.key, previous.siteId),
          patchIssue: (patch) =>
            patchJiraIssue(previous.key, patch, {
              sourceContext,
              siteId: previous.siteId,
              contextKey: mutationContextKey
            })
        })
        return { ok: true }
      } catch (error) {
        const message =
          readIpcErrorDetail(error) ??
          translate('auto.components.JiraIssueWorkspace.ea21952aa3', 'Failed to update Jira issue.')
        if (field !== 'transition') {
          toast.error(message)
        }
        return { ok: false, error: message }
      } finally {
        if (requestId === requestIdRef.current) {
          setPendingField(null)
        }
      }
    },
    [
      displayed,
      editedFieldsRef,
      patchJiraIssue,
      pendingField,
      mutationContextKey,
      owner,
      requestIdRef,
      requestKey,
      setPendingField,
      siteId,
      sourceContext
    ]
  )
  const { handleSaveTitle, handleSaveLabels, actionItems } = useJiraIssueWorkspaceActions({
    displayed,
    titleDraft,
    labelsDraft,
    labelsSource,
    setTitleDraft,
    setLabelsDraft,
    setLabelsSource,
    mutateIssue
  })

  return (
    <Sheet open={issue !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        showCloseButton={false}
        className="w-[min(92vw,780px)] p-0 sm:max-w-[780px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <VisuallyHidden.Root asChild>
          <SheetTitle>
            {displayed?.title ?? t('auto.components.JiraIssueWorkspace.ef21405c6d', 'Jira issue')}
          </SheetTitle>
        </VisuallyHidden.Root>
        <VisuallyHidden.Root asChild>
          <SheetDescription>
            {t(
              'auto.components.JiraIssueWorkspace.857bd2f88f',
              'Preview, edit, and start work from the selected issue.'
            )}
          </SheetDescription>
        </VisuallyHidden.Root>

        {displayed ? (
          <>
            {issue ? (
              <JiraIssueWorkspaceSaveGuards
                requestKey={requestKey}
                titleDraft={titleDraft}
                handleSaveTitle={handleSaveTitle}
              />
            ) : null}
            <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
              <JiraIssueWorkspaceHeader
                displayed={displayed}
                issueLoading={issueLoading}
                onUse={onUse}
                onClose={onClose}
              />

              <JiraIssueMetadataBar
                key={metadataKey}
                displayed={displayed}
                pendingField={pendingField}
                transitions={transitions}
                transitionsLoading={transitionsLoading}
                transitionsError={transitionsError}
                reloadTransitions={() => void loadTransitions(displayed, requestIdRef.current)}
                priorities={priorities}
                sourceContext={sourceContext}
                owner={owner}
                runtimeContextKey={runtimeContextKey}
                mutateIssue={mutateIssue}
              />

              <JiraIssueWorkspaceContent
                displayed={displayed}
                imageTarget={owner}
                titleDraft={titleDraft}
                setTitleDraft={setTitleDraft}
                labelsDraft={labelsDraft}
                setLabelsDraft={setLabelsDraft}
                handleSaveTitle={handleSaveTitle}
                handleSaveLabels={handleSaveLabels}
                pendingField={pendingField}
                comments={comments}
                commentsError={commentsError}
                commentsLoading={commentsLoading}
                retryComments={() => void loadComments(displayed, requestIdRef.current)}
                onUse={onUse}
                actionItems={actionItems}
              />

              <JiraIssueCommentComposer
                commentDraft={unsentComment.body}
                setCommentDraft={unsentComment.setBody}
                commentSubmitting={unsentComment.sending}
                handleSubmitComment={() => void handleSubmitComment()}
              />
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  )
}
