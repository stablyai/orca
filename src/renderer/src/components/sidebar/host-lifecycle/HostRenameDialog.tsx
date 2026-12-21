import React, { useMemo, useState } from 'react'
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
import {
  runtimeEnvironmentById,
  runtimeEnvironmentByManagedSshTargetId
} from '@/runtime/hosts/runtime-environment-catalog-index'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  applyResolvedHostRename,
  resolveHostDisplayLabelIdentity,
  resolveHostDisplayLabelOverride
} from '../../../../../shared/execution-host/host-display-label-identity'
import { appStoreActions } from '@/store/actions'

type HostRenameDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  /** The label the host shows by default, used as the placeholder and reset target. */
  derivedLabel: string
  /** Optional ref to refocus on close (e.g. row menu trigger) with optional fallback. */
  returnFocusRef?: React.RefObject<HTMLButtonElement | null>
  fallbackFocusRef?: React.RefObject<HTMLButtonElement | null>
}

export function HostRenameDialog({
  open,
  onOpenChange,
  hostId,
  derivedLabel,
  returnFocusRef,
  fallbackFocusRef
}: HostRenameDialogProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const identity = useMemo(
    () =>
      resolveHostDisplayLabelIdentity(hostId, {
        sshTargetIds: sshTargetLabels,
        getEnvironmentById: (id) => runtimeEnvironmentById(runtimeEnvironments, id),
        getEnvironmentByManagedSshTargetId: (targetId) =>
          runtimeEnvironmentByManagedSshTargetId(runtimeEnvironments, targetId)
      }),
    [hostId, runtimeEnvironments, sshTargetLabels]
  )
  const currentOverride = resolveHostDisplayLabelOverride({ hostSettingOverrides }, identity)
  const [value, setValue] = useState(currentOverride ?? '')
  const [saving, setSaving] = useState(false)

  // Seed persisted names on every open so canceled drafts cannot reappear.
  const [seededFor, setSeededFor] = useState({ open, currentOverride })
  if (seededFor.open !== open || seededFor.currentOverride !== currentOverride) {
    setSeededFor({ open, currentOverride })
    if (open) {
      setValue(currentOverride ?? '')
    }
  }

  const commit = async (nextLabel: string): Promise<void> => {
    if (saving) {
      return
    }
    const { nextOverrides, changed } = applyResolvedHostRename(
      useAppStore.getState().settings,
      identity,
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

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) {
          onOpenChange(next)
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        onCloseAutoFocus={
          returnFocusRef
            ? (event) => {
                const trigger = returnFocusRef.current
                returnFocusRef.current = null
                const target = trigger?.isConnected ? trigger : fallbackFocusRef?.current
                if (target?.isConnected) {
                  event.preventDefault()
                  target.focus()
                }
              }
            : undefined
        }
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
                void commit(value)
              }
            }}
          />
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={!currentOverride || saving}
            onClick={() => void commit('')}
          >
            {t('auto.components.sidebar.HostRenameDialog.4d5e6f7a8b', 'Reset to default')}
          </Button>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {t('auto.components.sidebar.HostRenameDialog.5e6f7a8b9c', 'Cancel')}
            </Button>
            <Button type="button" disabled={saving} onClick={() => void commit(value)}>
              {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
