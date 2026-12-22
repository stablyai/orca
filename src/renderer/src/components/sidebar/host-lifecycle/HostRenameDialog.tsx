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
import { FieldResetButton } from '@/components/ui/field-reset-button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { runWithFinally } from '@/lib/run-with-finally'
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
    const { nextOverrides, changed } = applyResolvedHostRename(
      liveState.settings,
      currentIdentity,
      nextLabel
    )
    if (hasHostDisplayLabelIdentityChanged(openedIdentity, currentIdentity) || !changed) {
      onOpenChange(false)
      return
    }
    setSaving(true)
    await runWithFinally(
      async () => {
        try {
          await appStoreActions.updateSettingsOrThrow({ hostSettingOverrides: nextOverrides })
          if (mountedRef.current) {
            onOpenChange(false)
          }
        } catch (err) {
          toast.error(
            readIpcErrorDetail(err) ??
              t(
                'auto.components.sidebar.HostRenameDialog.saveFailed',
                'Failed to save display name'
              )
          )
        }
      },
      () => {
        if (mountedRef.current) {
          setSaving(false)
        }
      }
    )
  }

  const close = (): void => onOpenChange(false)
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
          <div className="relative">
            <Input
              id="host-rename-input"
              autoFocus
              disabled={saving}
              value={value}
              placeholder={derivedLabel}
              adornment={currentOverride ? 'trailing' : 'none'}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void commit(value)
                }
              }}
            />
            {currentOverride ? (
              <FieldResetButton
                disabled={saving}
                ariaLabel={t(
                  'auto.components.sidebar.HostRenameDialog.resetAriaLabel',
                  'Reset {{value0}} to default',
                  { value0: currentOverride }
                )}
                tooltip={t(
                  'auto.components.sidebar.HostRenameDialog.4d5e6f7a8b',
                  'Reset to default'
                )}
                onReset={() => void commit('')}
              />
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={close}>
            {t('auto.components.sidebar.HostRenameDialog.5e6f7a8b9c', 'Cancel')}
          </Button>
          <Button type="button" disabled={saving} onClick={() => void commit(value)}>
            {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
