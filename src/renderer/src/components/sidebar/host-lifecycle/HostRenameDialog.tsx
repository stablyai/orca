import React, { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ResetWithUndoButton } from '@/components/reset-with-undo/ResetWithUndoButton'
import { dismissResetUndo } from '@/components/reset-with-undo/reset-undo-toast'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { applyHostRename, getHostDisplayLabelOverride } from './host-rename-remove'

type HostRenameDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  /** The label the host shows by default, used as the placeholder and reset target. */
  derivedLabel: string
}

export function HostRenameDialog({
  open,
  onOpenChange,
  hostId,
  derivedLabel
}: HostRenameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const currentOverride = getHostDisplayLabelOverride(settings, hostId)
  const resetKey = `host-name:${hostId}`
  const [value, setValue] = useState(currentOverride ?? '')

  // Seed persisted names on every open so canceled drafts cannot reappear.
  const [seededFor, setSeededFor] = useState({ open, currentOverride })
  if (seededFor.open !== open || seededFor.currentOverride !== currentOverride) {
    setSeededFor({ open, currentOverride })
    if (open) {
      setValue(currentOverride ?? '')
    }
  }

  const submit = (): void => {
    void updateSettings({ hostSettingOverrides: applyHostRename(settings, hostId, value) })
    onOpenChange(false)
  }

  const reset = (): (() => void) | undefined => {
    const previous = currentOverride
    setValue('')
    void updateSettings({ hostSettingOverrides: applyHostRename(settings, hostId, '') })
    onOpenChange(false)
    if (!previous) {
      return undefined
    }
    return () => {
      // Rebuild from live settings so other hosts' overrides changed meanwhile survive.
      const latest = useAppStore.getState().settings
      if (getHostDisplayLabelOverride(latest, hostId) === undefined) {
        void updateSettings({ hostSettingOverrides: applyHostRename(latest, hostId, previous) })
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.HostRenameDialog.1a2b3c4d5e', 'Rename host')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.HostRenameDialog.2b3c4d5e6f',
              'This label is shown only on this computer. Leave it blank to use the default name.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="host-rename-input">
            {t('auto.components.sidebar.HostRenameDialog.3c4d5e6f7a', 'Display name')}
          </Label>
          <Input
            id="host-rename-input"
            autoFocus
            value={value}
            placeholder={derivedLabel}
            onChange={(e) => {
              dismissResetUndo(resetKey)
              setValue(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
            }}
          />
        </div>
        <DialogFooter className="sm:justify-between">
          <ResetWithUndoButton
            variant="ghost"
            disabled={!currentOverride}
            resetKey={resetKey}
            undoLabel={t('auto.components.sidebar.HostRenameDialog.3c4d5e6f7a', 'Display name')}
            onReset={reset}
          >
            {t('auto.components.sidebar.HostRenameDialog.4d5e6f7a8b', 'Reset to default')}
          </ResetWithUndoButton>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('auto.components.sidebar.HostRenameDialog.5e6f7a8b9c', 'Cancel')}
            </Button>
            <Button type="button" onClick={submit}>
              {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
