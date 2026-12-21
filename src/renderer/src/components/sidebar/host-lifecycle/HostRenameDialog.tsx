import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  applyResolvedHostRename,
  hasHostDisplayLabelIdentityChanged,
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride
} from './host-rename-remove'
import { appStoreActions } from '@/store/actions'

type HostRenameDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  /** The label the host shows by default, used as the placeholder and reset target. */
  derivedLabel: string
  /** Optional ref to refocus on close (e.g. row menu trigger). */
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>
}

export function HostRenameDialog({
  open,
  onOpenChange,
  hostId,
  derivedLabel,
  returnFocusRef
}: HostRenameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const hostSettingOverrides = useAppStoreKey('settings', (s) => s?.hostSettingOverrides)
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const liveIdentity = resolveHostDisplayLabelIdentity(hostId, {
    runtimeEnvironments,
    sshTargetLabels
  })
  const [openedIdentity] = useState(() => liveIdentity)
  const identityChanged = hasHostDisplayLabelIdentityChanged(openedIdentity, liveIdentity)
  const currentOverride = resolveHostDisplayLabelOverride({ hostSettingOverrides }, liveIdentity)
  const [value, setValue] = useState(currentOverride ?? '')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open && identityChanged && !saving) {
      onOpenChange(false)
    }
  }, [open, identityChanged, saving, onOpenChange])

  const commit = async (nextLabel: string): Promise<void> => {
    if (saving) {
      return
    }
    const liveState = useAppStore.getState()
    const currentIdentity = resolveHostDisplayLabelIdentity(hostId, liveState)
    if (hasHostDisplayLabelIdentityChanged(openedIdentity, currentIdentity)) {
      onOpenChange(false)
      return
    }
    const { nextOverrides, changed } = applyResolvedHostRename(
      liveState.settings,
      currentIdentity,
      nextLabel
    )
    if (!changed) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow({ hostSettingOverrides: nextOverrides })
      if (mountedRef.current) {
        onOpenChange(false)
      }
    } catch (err) {
      toast.error(
        readIpcErrorDetail(err) ??
          t('auto.components.sidebar.HostRenameDialog.saveFailed', 'Failed to save display name')
      )
    } finally {
      if (mountedRef.current) {
        setSaving(false)
      }
    }
  }

  const close = (): void => onOpenChange(false)
  const submit = (): void => void commit(value)
  const reset = (): void => void commit('')
  const refocus = (event: Event): void => {
    if (returnFocusRef?.current?.isConnected) {
      event.preventDefault()
      returnFocusRef.current.focus()
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={returnFocusRef ? refocus : undefined}
      >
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
            disabled={saving}
            value={value}
            placeholder={derivedLabel}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submit()
              }
            }}
          />
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={!currentOverride || saving}
            onClick={reset}
          >
            {t('auto.components.sidebar.HostRenameDialog.4d5e6f7a8b', 'Reset to default')}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={close}>
              {t('auto.components.sidebar.HostRenameDialog.5e6f7a8b9c', 'Cancel')}
            </Button>
            <Button type="button" disabled={saving} onClick={submit}>
              {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
