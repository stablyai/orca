import { useCallback, useContext } from 'react'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

async function confirmDiscardUnsavedDraft(
  confirm: ConfirmationDialogContextValue | null,
  hasUnsavedDraft: boolean,
  destination: 'projects' | 'hosts' | 'leave'
): Promise<boolean> {
  if (!hasUnsavedDraft || !confirm) {
    return true
  }
  const description =
    destination === 'projects'
      ? translate(
          'auto.components.new.workspace.manageSettings.discardForProjectsDescription',
          'Opening project settings will close this form and discard your unsaved changes.'
        )
      : destination === 'hosts'
        ? translate(
            'auto.components.new.workspace.manageSettings.discardForHostsDescription',
            'Opening host settings will close this form and discard your unsaved changes.'
          )
        : translate(
            'auto.components.new.workspace.manageSettings.discardGenericDescription',
            'Leaving this form will discard your unsaved changes.'
          )
  return confirm({
    title: translate(
      'auto.components.new.workspace.manageSettings.discardTitle',
      'Discard unsaved changes?'
    ),
    description,
    confirmLabel: translate('auto.components.settings.Settings.65358016ea', 'Discard'),
    confirmVariant: 'destructive',
    aboveMenus: true
  })
}

export function useConfirmDiscardDraftAction(
  hasUnsavedDraft: boolean
): (action: () => void) => void {
  const confirm = useContext(ConfirmationDialogContext)
  return useCallback(
    (action: () => void) => {
      void confirmDiscardUnsavedDraft(confirm, hasUnsavedDraft, 'leave').then((approved) => {
        if (approved) {
          action()
        }
      })
    },
    [confirm, hasUnsavedDraft]
  )
}

export function useManageProjectsSettingsAction(
  hasUnsavedDraft: boolean,
  onBeforeOpen?: () => void
): (repoId: string | null, hostId?: ExecutionHostId) => void {
  const confirm = useContext(ConfirmationDialogContext)
  return useCallback(
    (repoId: string | null, hostId?: ExecutionHostId) => {
      void confirmDiscardUnsavedDraft(confirm, hasUnsavedDraft, 'projects').then((approved) => {
        if (approved) {
          onBeforeOpen?.()
          openManageProjectsSettings(repoId, hostId)
        }
      })
    },
    [confirm, hasUnsavedDraft, onBeforeOpen]
  )
}

export function useManageHostsSettingsAction(
  hasUnsavedDraft: boolean,
  onBeforeOpen?: () => boolean | void
): () => void {
  const confirm = useContext(ConfirmationDialogContext)
  return useCallback(() => {
    void confirmDiscardUnsavedDraft(confirm, hasUnsavedDraft, 'hosts').then((approved) => {
      if (approved && onBeforeOpen?.() !== false) {
        openManageHostsSettings()
      }
    })
  }, [confirm, hasUnsavedDraft, onBeforeOpen])
}

export function openManageProjectsSettings(repoId?: string | null, hostId?: ExecutionHostId): void {
  const state = useAppStore.getState()
  const targetRepoId = repoId || state.repos[0]?.id || null
  state.openSettingsTarget(
    targetRepoId
      ? { pane: 'repo', repoId: targetRepoId, ...(repoId && hostId ? { hostId } : {}) }
      : { pane: 'general', repoId: null }
  )
  state.openSettingsPage()
  state.closeModal()
}

export function openManageHostsSettings(): void {
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'servers', repoId: null })
  state.openSettingsPage()
  state.closeModal()
}
