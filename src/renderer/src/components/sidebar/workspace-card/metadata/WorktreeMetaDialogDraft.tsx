import React, { useCallback, useRef, useState } from 'react'
import { useCancelledDialogFocus } from '@/components/dismiss/use-cancelled-dialog-focus'
import { getWorktreeMetaDialogOwner } from './worktree-meta-dialog-owner'
import { Plus } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { useWorktreeMetaWorkspace } from './use-worktree-meta-workspace'
import {
  getScreenSubmitShortcutLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { WorktreeDisplayNameField } from './WorktreeDisplayNameField'
import { WorktreeLinkedItemsField } from './WorktreeLinkedItemsField'
import { buildWorkspaceAttachmentEdits } from '@/lib/workspace/references/worktree-attachment-editing'
import { resizeCommentTextarea } from './worktree-comment-textarea-sizing'
import {
  isImeOwnedKeyboardEvent,
  useImeEnterGestureOwnership
} from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { runWithFinally } from '@/lib/run-with-finally'
import { appStoreActions } from '@/store/actions'
import { WorktreeAccountField } from './WorktreeAccountField'
import {
  agentAccountPinField,
  pickAgentAccountPins,
  changedAgentAccountPins,
  type AgentAccountPins
} from '#shared/agent-accounts/agent-account-pin'
import { readUnnamedThreadName } from '../../threads/unified/shown-thread-name'

const WorktreeMetaDialogDraft = React.memo(function WorktreeMetaDialogDraft() {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeModal = useAppStoreKey('activeModal')
  const modalData = useAppStoreKey('modalData')
  const { markCancelled, focusProps } = useCancelledDialogFocus()
  // After a save, too, nothing else takes the keyboard.
  const close = (): void => {
    markCancelled()
    appStoreActions.closeModal()
  }
  const updateWorktreeMeta = appStoreActions.updateWorktreeMeta
  const isOpen = activeModal === 'edit-meta'
  const dialogOwner = getWorktreeMetaDialogOwner({ activeModal, modalData })
  const worktreeId = typeof modalData.worktreeId === 'string' ? modalData.worktreeId : ''
  const ownerRepoId = typeof modalData.repoId === 'string' ? modalData.repoId : null
  const executionHostId =
    typeof modalData.executionHostId === 'string'
      ? (parseExecutionHostId(modalData.executionHostId)?.id ?? undefined)
      : undefined
  const focusField = typeof modalData.focus === 'string' ? modalData.focus : 'comment'
  const suppressHostedReviewRefresh = modalData.suppressHostedReviewRefresh === true
  const suggestedReviewNumber =
    typeof modalData.currentReview === 'number'
      ? modalData.currentReview
      : typeof modalData.currentPR === 'number'
        ? modalData.currentPR
        : null
  const suggestedReviewProvider = modalData.reviewProvider === 'gitlab' ? 'gitlab' : 'github'
  const { worktree, isFolderWorkspace, workspaceHostId } = useWorktreeMetaWorkspace({
    worktreeId,
    ownerRepoId,
    executionHostId
  })
  const repo = useAppStoreKeyWhen(
    Boolean(worktree && workspaceHostId && !isFolderWorkspace),
    'repos',
    (repos) =>
      worktree && workspaceHostId && !isFolderWorkspace
        ? (findIndexedRepoOwnerForHost(repos, worktree.repoId, workspaceHostId) ?? undefined)
        : undefined,
    undefined
  )
  const [initial] = useState(() => ({
    // The field says it is what the sidebar shows, and saving it unchanged still sets no name.
    displayName:
      (worktree && readUnnamedThreadName(worktree, t)) ??
      (typeof modalData.currentDisplayName === 'string'
        ? modalData.currentDisplayName
        : (worktree?.displayName ?? '')),
    comment:
      typeof modalData.currentComment === 'string'
        ? modalData.currentComment
        : (worktree?.comment ?? ''),
    items: getWorkspaceAttachments(worktree ?? {}),
    accountPins: pickAgentAccountPins(worktree)
  }))
  const [displayNameInput, setDisplayNameInput] = useState(initial.displayName)
  const [pendingShortcodes] = useState(() => new PendingWorkspaceEmojiShortcodes())
  // Why: retyping the automatic branch name is still an explicit name, so editing pins it.
  const [displayNameEdited, setDisplayNameEdited] = useState(false)
  const [commentInput, setCommentInput] = useState(initial.comment)
  const [items, setItems] = useState<WorkspaceAttachment[]>(initial.items)
  const [accountPins, setAccountPins] = useState<AgentAccountPins>(initial.accountPins)
  const [notesOpen, setNotesOpen] = useState(
    Boolean(initial.comment.trim()) || focusField === 'comment'
  )
  const [saving, setSaving] = useState(false)
  const [awaitingEmoji, setAwaitingEmoji] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [dialogElement, setDialogElement] = useState<HTMLElement | null>(null)
  const displayNameInputRef = useRef<HTMLInputElement>(null)
  const linkInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const focusNotesOnMountRef = useRef(false)
  const mountedRef = useMountedRef()
  const commentIme = useImeEnterGestureOwnership()

  const attachmentEdits = buildWorkspaceAttachmentEdits({ initial: initial.items, draft: items })
  const handleSave = async (): Promise<void> => {
    if (!worktreeId || !worktree || saving) {
      return
    }
    setSaving(true)
    setSaveError(null)
    await runWithFinally(
      async () => {
        let settledName = displayNameInput
        if (displayNameEdited && pendingShortcodes.isAwaited(displayNameInput)) {
          setAwaitingEmoji(true)
          settledName = await pendingShortcodes.resolve(displayNameInput)
          setAwaitingEmoji(false)
        }
        const displayName = settledName.trim()
        const updates = {
          ...(displayNameEdited || displayName !== initial.displayName ? { displayName } : {}),
          ...(commentInput.trim() !== initial.comment ? { comment: commentInput.trim() } : {}),
          ...attachmentEdits,
          ...changedAgentAccountPins(initial.accountPins, accountPins)
        }
        const result =
          executionHostId || suppressHostedReviewRefresh
            ? await updateWorktreeMeta(worktreeId, updates, {
                ...(executionHostId ? { executionHostId } : {}),
                ...(suppressHostedReviewRefresh ? { suppressHostedReviewRefresh: true } : {})
              })
            : await updateWorktreeMeta(worktreeId, updates)
        if (
          !mountedRef.current ||
          getWorktreeMetaDialogOwner(useAppStore.getState()) !== dialogOwner
        ) {
          return
        }
        if (!result.ok) {
          if (mountedRef.current) {
            setSaveError(result.error)
          }
          return
        }
        close()
        if (typeof modalData.afterSave === 'function') {
          try {
            void Promise.resolve(modalData.afterSave({ worktreeId, updates })).catch(console.error)
          } catch (error) {
            console.error(error)
          }
        }
      },
      () => {
        if (mountedRef.current) {
          setSaving(false)
        }
      }
    )
  }

  const setCommentTextareaRef = useCallback(
    (textarea: HTMLTextAreaElement | null) => {
      textareaRef.current = textarea
      if (textarea && isOpen) {
        resizeCommentTextarea(textarea)
        if (focusNotesOnMountRef.current) {
          focusNotesOnMountRef.current = false
          textarea.focus()
        }
      }
    },
    [isOpen]
  )

  const hasUnsavedEdits =
    displayNameInput !== initial.displayName ||
    commentInput !== initial.comment ||
    attachmentEdits.linkedItems !== undefined

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !saving) {
          close()
        }
      }}
    >
      <DialogContent
        ref={setDialogElement}
        data-unsaved-draft={hasUnsavedEdits || undefined}
        className="max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-[640px]"
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasUnsavedEdits)}
        onEscapeKeyDown={(event) => {
          const search = linkInputRef.current
          // Esc in the link search clears it first; a held key must not close the dialog after it clears.
          if (
            event.repeat ||
            isImeOwnedKeyboardEvent(event) ||
            textareaRef.current?.dataset.imeComposing === 'true' ||
            search?.dataset.imeComposing === 'true' ||
            (event.target === search && Boolean(search?.value))
          ) {
            event.preventDefault()
          }
        }}
        onCloseAutoFocus={focusProps.onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          focusProps.onOpenAutoFocus()
          event.preventDefault()
          if (focusField === 'displayName') {
            displayNameInputRef.current?.focus()
          } else if (focusField === 'issue' || focusField === 'pr' || focusField === 'links') {
            linkInputRef.current?.focus()
          } else {
            textareaRef.current?.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('workspace.links.details', 'Workspace details')}</DialogTitle>
          <DialogDescription>
            {t(
              'workspace.links.description',
              'Attach reviews and tasks, and keep notes for this workspace.'
            )}
          </DialogDescription>
        </DialogHeader>
        {/* Why: overflow clips the fields' 3px focus ring; -mx-1/px-1 makes room without shifting them. */}
        <div className="-mx-1 min-h-0 space-y-4 overflow-y-auto px-1 scrollbar-sleek">
          <WorktreeDisplayNameField
            disabled={saving}
            inputRef={displayNameInputRef}
            onEnter={handleSave}
            onValueChange={(value) => {
              setDisplayNameInput(value)
              setDisplayNameEdited(true)
            }}
            pendingShortcodes={pendingShortcodes}
            portalContainer={dialogElement}
            // Not disabled: that drops focus, so a failed save could not be retried from the keyboard.
            readOnly={awaitingEmoji}
            value={displayNameInput}
          />
          <WorktreeLinkedItemsField
            key={`${worktreeId}:${isOpen}`}
            items={items}
            onItemsChange={setItems}
            onSave={handleSave}
            repo={repo}
            workspace={worktree}
            isFolderWorkspace={isFolderWorkspace}
            inputRef={linkInputRef}
            initialInput={
              suggestedReviewNumber !== null &&
              !items.some(
                (item) =>
                  item.provider === suggestedReviewProvider &&
                  item.type !== 'issue' &&
                  item.number === suggestedReviewNumber
              )
                ? String(suggestedReviewNumber)
                : ''
            }
            initialKind={
              focusField === 'pr'
                ? modalData.reviewProvider === 'gitlab'
                  ? 'gitlab-mr'
                  : 'github-pr'
                : 'github-issue'
            }
            disabled={saving}
          />
          <WorktreeAccountField
            host={
              worktree && workspaceHostId ? { hostId: workspaceHostId, path: worktree.path } : null
            }
            projectPins={repo}
            value={accountPins}
            disabled={saving}
            onChange={(agent, accountId) =>
              setAccountPins((current) => ({
                ...current,
                [agentAccountPinField(agent)]: accountId ?? undefined
              }))
            }
          />
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              {notesOpen ? (
                <Label htmlFor="workspace-comment">{t('workspace.links.notes', 'Notes')}</Label>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={saving}
                  onClick={() => {
                    focusNotesOnMountRef.current = true
                    setNotesOpen(true)
                  }}
                >
                  <Plus />
                  {t('workspace.links.addNotes', 'Add notes')}
                </Button>
              )}
              <span className="text-xs text-muted-foreground">
                {t('workspace.links.notesOptional', 'Optional · Markdown')}
              </span>
            </div>
            {notesOpen ? (
              <>
                <Textarea
                  id="workspace-comment"
                  ref={setCommentTextareaRef}
                  value={commentInput}
                  disabled={saving}
                  onChange={(event) => {
                    setCommentInput(event.target.value)
                    resizeCommentTextarea(event.currentTarget)
                  }}
                  onCompositionStart={(event) => {
                    commentIme.setComposing(true)
                    event.currentTarget.dataset.imeComposing = 'true'
                  }}
                  onCompositionEnd={(event) => {
                    commentIme.setComposing(false)
                    delete event.currentTarget.dataset.imeComposing
                  }}
                  onBlur={(event) => {
                    commentIme.reset()
                    delete event.currentTarget.dataset.imeComposing
                  }}
                  onKeyDown={(event) => {
                    if (
                      commentIme.ownsKeyDown(event) ||
                      isImeOwnedKeyboardEvent(event) ||
                      commentIme.isComposing()
                    ) {
                      return
                    }
                    const plainEnter =
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.altKey &&
                      !event.metaKey &&
                      !event.ctrlKey
                    if (plainEnter || isScreenSubmitShortcut(event)) {
                      event.preventDefault()
                      event.stopPropagation()
                      void handleSave()
                    }
                  }}
                  placeholder={t(
                    'auto.components.sidebar.WorktreeMetaDialog.030d484fc0',
                    'Notes about this worktree...'
                  )}
                  rows={3}
                  className="max-h-60 resize-none"
                />
                <p className="text-[11px] text-muted-foreground">
                  {t(
                    'workspace.links.commentHelp',
                    'Markdown supported. Enter or {{shortcut}} to save · Shift+Enter for a new line.',
                    { shortcut: getScreenSubmitShortcutLabel() }
                  )}
                </p>
              </>
            ) : null}
          </div>
        </div>
        <div className="space-y-2">
          {saveError ? (
            <p role="alert" className="text-xs text-destructive">
              {saveError}
            </p>
          ) : null}
          <DialogFooter>
            <p className="mr-auto text-xs text-muted-foreground">
              {t('workspace.links.saveHint', 'Changes apply when you save')}
            </p>
            <Button variant="ghost" size="sm" disabled={saving} onClick={close}>
              {t('auto.components.sidebar.WorktreeMetaDialog.3db0a2a593', 'Cancel')}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={!worktreeId || !worktree || saving}>
              {saving
                ? t('auto.components.sidebar.WorktreeMetaDialog.61d6f612cf', 'Saving...')
                : t('auto.components.sidebar.WorktreeMetaDialog.2174f17011', 'Save')}
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
})

export default WorktreeMetaDialogDraft
