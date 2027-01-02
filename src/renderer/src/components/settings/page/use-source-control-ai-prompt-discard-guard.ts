import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import type { SettingsStoreModel } from './use-settings-store-model'

type Model = Pick<
  SettingsStoreModel,
  | 'confirm'
  | 'hasUnsavedBranchPromptChanges'
  | 'hasUnsavedChatPromptChanges'
  | 'hasUnsavedCommitPromptChanges'
  | 'setHasUnsavedBranchPromptChanges'
  | 'setHasUnsavedChatPromptChanges'
  | 'setHasUnsavedCommitPromptChanges'
  | 'setSourceControlAiPromptDiscardSignal'
>

// One discard question for global and per-repository AI prompt drafts in Settings.
export function useSourceControlAiPromptDiscardGuard(model: Model) {
  const {
    confirm,
    hasUnsavedBranchPromptChanges,
    hasUnsavedChatPromptChanges,
    hasUnsavedCommitPromptChanges,
    setHasUnsavedBranchPromptChanges,
    setHasUnsavedChatPromptChanges,
    setHasUnsavedCommitPromptChanges,
    setSourceControlAiPromptDiscardSignal
  } = model
  const [hasUnsavedRepoAiPromptChanges, setHasUnsavedRepoAiPromptChanges] = useState(false)
  const hasUnsavedChanges =
    hasUnsavedCommitPromptChanges ||
    hasUnsavedBranchPromptChanges ||
    hasUnsavedChatPromptChanges ||
    hasUnsavedRepoAiPromptChanges
  // The once-registered close guard reads current dirty state through a ref.
  const hasUnsavedChangesRef = useRef(hasUnsavedChanges)

  // Ask without clearing drafts because a later close guard may still veto.
  const promptDiscard = useCallback(
    (signal?: AbortSignal): Promise<boolean> => {
      return confirm({
        signal,
        title: translate(
          'auto.components.settings.Settings.17bdee4ff1',
          'Discard unsaved AI settings?'
        ),
        description: translate(
          'auto.components.settings.Settings.43b68e10f0',
          'You have unsaved AI settings. Leaving will discard them.'
        ),
        confirmLabel: translate('auto.components.settings.Settings.65358016ea', 'Discard'),
        confirmVariant: 'destructive',
        aboveMenus: true
      })
    },
    [confirm]
  )

  const confirmDiscard = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      if (!hasUnsavedChanges) {
        return true
      }
      const shouldDiscard = await promptDiscard(signal)
      if (shouldDiscard) {
        setSourceControlAiPromptDiscardSignal((signal) => signal + 1)
        setHasUnsavedCommitPromptChanges(false)
        setHasUnsavedBranchPromptChanges(false)
        setHasUnsavedChatPromptChanges(false)
        setHasUnsavedRepoAiPromptChanges(false)
      }
      return shouldDiscard
    },
    [
      promptDiscard,
      hasUnsavedChanges,
      setSourceControlAiPromptDiscardSignal,
      setHasUnsavedCommitPromptChanges,
      setHasUnsavedBranchPromptChanges,
      setHasUnsavedChatPromptChanges,
      setHasUnsavedRepoAiPromptChanges
    ]
  )

  useLayoutEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges
  })

  return {
    hasUnsavedChanges,
    hasUnsavedChangesRef,
    promptDiscard,
    confirmDiscard,
    setHasUnsavedRepoAiPromptChanges
  }
}
