import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { runOnFieldLeave } from '@/components/ui/run-on-field-leave'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'

import { LinearIssueMarkdownDescriptionEditor } from '@/components/task-page/linear/issue-workspace/LinearIssueMarkdownDescriptionEditor'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useSaveOnClose } from '@/app-shell/shutdown/use-save-on-close'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getScreenSubmitShortcutLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import {
  ORCA_APP_RESTART_STARTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT
} from '#shared/updater/updater-renderer-events'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import {
  getLinearIssueTextSavePlan,
  type LinearIssueTextField
} from './linear-issue-text-save-plan'
import {
  createLinearIssueTextDraftState,
  editLinearDescription,
  endLinearIssueTextSave,
  forgetRefusedLinearIssueText,
  isLatestLinearIssueTextSave,
  keepRefusedLinearIssueText,
  linearIssueTextDraftKey,
  resolveLinearIssueTextDraftState,
  restoreRefusedLinearIssueText,
  startLinearIssueTextSave,
  withSentLinearIssueText
} from './linear-issue-text-draft-state'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'

type LinearIssueTextEditorProps = {
  issue: LinearIssue
  density?: 'page' | 'drawer'
  fields?: 'all' | 'title' | 'description'
  sourceContext?: TaskSourceContext | null
}

function useSaveTextOnClose(
  fields: 'all' | LinearIssueTextField,
  draftKey: string,
  saveField: (field: LinearIssueTextField) => Promise<void>
) {
  const inFlightSaves = useRef(new Set<Promise<void>>())
  const trackSave = useCallback((save: Promise<void>): Promise<void> => {
    inFlightSaves.current.add(save)
    return save.finally(() => inFlightSaves.current.delete(save))
  }, [])
  // The description's editor blurs when removed; a removed title field does not.
  const titleFocused = useRef(false)
  useSaveOnClose(() => {
    if (titleFocused.current) {
      void saveField('title')
    }
  })
  const saveShownFields = useLatestHandler(async (): Promise<void> => {
    if (fields !== 'description') {
      void trackSave(saveField('title'))
    }
    if (fields !== 'title') {
      void trackSave(saveField('description'))
    }
    await Promise.all(inFlightSaves.current)
  })
  useSaveBeforeWindowClose(draftKey, saveShownFields)
  // A restart, an update install or a closing browser tab skips the close guards.
  useEffect(() => {
    window.addEventListener('pagehide', saveShownFields)
    window.addEventListener(ORCA_APP_RESTART_STARTED_EVENT, saveShownFields)
    window.addEventListener(ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, saveShownFields)
    return () => {
      window.removeEventListener('pagehide', saveShownFields)
      window.removeEventListener(ORCA_APP_RESTART_STARTED_EVENT, saveShownFields)
      window.removeEventListener(ORCA_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, saveShownFields)
    }
  }, [saveShownFields])
  const setTitleFocused = useCallback((focused: boolean): void => {
    titleFocused.current = focused
  }, [])
  return { setTitleFocused, trackSave }
}

export function LinearIssueTextEditor({
  issue,
  density = 'page',
  fields = 'all',
  sourceContext
}: LinearIssueTextEditorProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const draftKey = linearIssueTextDraftKey(sourceContext, issue.id)
  const [draftState, setDraftState] = useState(() =>
    createLinearIssueTextDraftState(draftKey, issue)
  )
  const [savingField, setSavingField] = useState<LinearIssueTextField | null>(null)
  const isShownDraft = useLatestHandler((key: string) => key === draftKey)
  const mountedRef = useMountedRef()
  const resolvedDraftState = resolveLinearIssueTextDraftState(draftState, draftKey, issue)
  const draftKeyChanged = draftState.draftKey !== draftKey
  if (resolvedDraftState !== draftState) {
    // Reconcile untouched drafts before paint without clobbering unsaved fields when Linear pushes changes.
    setDraftState(resolvedDraftState)
    if (draftKeyChanged && savingField !== null) {
      setSavingField(null)
    }
  }
  useEffect(() => forgetRefusedLinearIssueText(draftKey), [draftKey])
  const titleDraft = resolvedDraftState.title
  const [attempted, setAttempted] = useSubmitAttempt(!draftKeyChanged && !titleDraft.trim())
  const titleError = useFieldError(
    attempted && t('auto.components.LinearIssueTextEditor.1e08a1ec80', 'Title is required')
  )
  const descriptionDraft = resolvedDraftState.description
  const { descriptionEdit } = resolvedDraftState
  const readDescriptionRef = useRef<(() => string) | null>(null)
  const submitShortcutLabel = getScreenSubmitShortcutLabel()
  const updateTitleDraft = useCallback(
    (title: string): void => {
      setDraftState((current) => ({
        ...resolveLinearIssueTextDraftState(current, draftKey, issue),
        title
      }))
    },
    [draftKey, issue]
  )
  const updateDescriptionDraft = useCallback(
    (description: string): void => {
      setDraftState((current) =>
        editLinearDescription(
          resolveLinearIssueTextDraftState(current, draftKey, issue),
          description
        )
      )
    },
    [draftKey, issue]
  )

  const saveField = useCallback(
    async (field: LinearIssueTextField, descriptionOverride?: string) => {
      const text =
        field === 'title'
          ? titleDraft
          : (descriptionOverride ?? readDescriptionRef.current?.() ?? descriptionDraft)
      const savePlan = getLinearIssueTextSavePlan({
        descriptionDraft: text,
        field,
        issue: { description: issue.description, title: issue.title },
        titleDraft
      })
      if (savePlan.kind === 'empty-title') {
        setAttempted(true)
        return
      }
      if (savePlan.kind === 'unchanged') {
        return
      }

      const { patch } = savePlan
      const save = startLinearIssueTextSave(draftKey, field, text, descriptionEdit)
      if (!save) {
        return
      }
      setDraftState((current) => withSentLinearIssueText(current, save))
      setSavingField(field)
      try {
        const result = await writeLinearIssue(issue, patch, providerSettings, async () =>
          linearUpdateIssue(
            providerSettings,
            issue.id,
            field === 'description' ? { ...patch, ...(await save.start) } : patch,
            issue.workspaceId
          )
        )
        if (!result.ok) {
          throw new Error(taskProviderErrorMessage(result))
        }
        save.settle(true)
      } catch (error) {
        save.settle(false)
        if (isLatestLinearIssueTextSave(save)) {
          if (mountedRef.current && isShownDraft(draftKey)) {
            setDraftState((current) => restoreRefusedLinearIssueText(current, issue, save))
          } else {
            keepRefusedLinearIssueText(issue, save)
          }
        }
        toast.error(
          readIpcErrorDetail(error) ??
            (field === 'title'
              ? translate('taskProviders.linear.titleUpdateFailed', 'Failed to update title')
              : translate(
                  'taskProviders.linear.descriptionUpdateFailed',
                  'Failed to update description'
                ))
        )
      } finally {
        endLinearIssueTextSave(save)
        if (mountedRef.current && isShownDraft(draftKey)) {
          setSavingField(null)
        }
      }
    },
    [
      descriptionDraft,
      descriptionEdit,
      draftKey,
      isShownDraft,
      issue,
      mountedRef,
      providerSettings,
      titleDraft,
      setAttempted
    ]
  )

  const { setTitleFocused, trackSave } = useSaveTextOnClose(
    fields,
    `${titleDraft}\0${descriptionDraft}`,
    saveField
  )

  const saveLeftTitle = useLatestHandler((): void => {
    setTitleFocused(false)
    void trackSave(saveField('title'))
  })

  const handleDescriptionKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (!isScreenSubmitShortcut(event)) {
        return
      }
      event.preventDefault()
      event.currentTarget.blur()
    },
    []
  )

  const saveDescriptionValue = useCallback(
    (value: string) => {
      updateDescriptionDraft(value)
      void trackSave(saveField('description', value))
    },
    [saveField, trackSave, updateDescriptionDraft]
  )

  const handleTitleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        event.currentTarget.blur()
        return
      }
      if (event.key === 'Escape') {
        const field = event.currentTarget
        event.preventDefault()
        // Blur saves the draft, so the saved title must be back before it.
        flushSync(() => updateTitleDraft(issue.title))
        field.blur()
        return
      }
      handleDescriptionKeyDown(event)
    },
    [handleDescriptionKeyDown, issue.title, updateTitleDraft]
  )

  const titleClass =
    density === 'page'
      ? 'text-[28px] font-semibold leading-tight'
      : 'text-[15px] font-semibold leading-tight'
  return (
    <div className="min-w-0">
      {fields !== 'description' ? (
        <div className="relative">
          <ImeTextarea
            {...titleError.props}
            value={titleDraft}
            onChange={(event) => updateTitleDraft(event.target.value)}
            onFocus={() => setTitleFocused(true)}
            onBlur={(event) => runOnFieldLeave(event.currentTarget, saveLeftTitle)}
            onKeyDown={handleTitleKeyDown}
            disabled={savingField === 'title'}
            rows={1}
            aria-label={t('auto.components.LinearIssueTextEditor.04d73b72dc', 'Issue title')}
            // CSS field sizing grows and rewraps titles without JS measurement.
            className={cn(
              'aria-invalid:border-destructive aria-invalid:ring-destructive/20 peer scrollbar-sleek block w-full resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1 py-0 text-foreground outline-none transition hover:border-border/50 hover:bg-accent/40 focus-visible:border-border focus-visible:bg-background focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-80',
              '[field-sizing:content]',
              titleClass
            )}
          />
          <div className="pointer-events-none absolute bottom-1.5 right-2 z-10 flex items-center gap-1 text-[10px] text-muted-foreground/75 opacity-0 transition-opacity peer-focus:opacity-100">
            <kbd className="inline-flex h-4 min-w-4 select-none items-center justify-center rounded border border-border bg-muted/70 px-1 font-mono text-[9px] font-medium shadow-xs">
              ↵
            </kbd>
            <span>{t('auto.components.LinearIssueTextEditor.947ba2d6f4', 'to save')}</span>
          </div>
          {savingField === 'title' ? (
            <LoaderCircle className="absolute right-2 top-2 size-4 animate-spin text-muted-foreground" />
          ) : null}
        </div>
      ) : null}

      {fields !== 'description' ? titleError.hint : null}
      {fields !== 'title' ? (
        <div className="relative">
          <LinearIssueMarkdownDescriptionEditor
            key={draftKey}
            value={descriptionDraft}
            savedValue={issue.description ?? ''}
            imageUrls={issue.descriptionImageUrls}
            onChange={updateDescriptionDraft}
            onSave={saveDescriptionValue}
            readTextRef={readDescriptionRef}
            density={density}
            disabled={savingField === 'description'}
            submitShortcutLabel={submitShortcutLabel}
          />
        </div>
      ) : null}
    </div>
  )
}
