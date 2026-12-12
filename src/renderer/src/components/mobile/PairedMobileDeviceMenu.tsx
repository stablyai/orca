import { useId, useRef, useState } from 'react'
import { MoreHorizontal, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { refreshPairedMobileDevices, type PairedMobileDevice } from './paired-mobile-devices'

export function PairedMobileDeviceMenu({
  device,
  onRevoke,
  disabled = false
}: {
  device: PairedMobileDevice
  onRevoke: () => void
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  const save = async (nickname: string | null): Promise<void> => {
    if (saving) {
      return
    }
    setSaving(true)
    setError(false)
    let saved: boolean
    try {
      const result = await window.api.mobile.setDeviceNickname({
        deviceId: device.deviceId,
        nickname
      })
      saved = result.saved
    } catch {
      saved = false
    }
    setSaving(false)
    if (saved) {
      setEditing(false)
      void refreshPairedMobileDevices({ force: true }).catch((refreshError: unknown) => {
        console.error('Failed to refresh paired device names', refreshError)
      })
    } else if (editing) {
      setError(true)
    } else {
      toast.error(
        t(
          'auto.components.mobile.PairedMobileDeviceMenu.saveFailed',
          'Could not save the device name. Try again.'
        )
      )
    }
  }

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            variant="ghost"
            size="icon-sm"
            disabled={disabled || saving}
            aria-label={t(
              'auto.components.mobile.PairedMobileDeviceMenu.actions',
              'Actions for {{name}}',
              { name: device.name }
            )}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (editing) {
              event.preventDefault()
            }
          }}
        >
          {device.detectedName !== undefined && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  setValue(device.nickname ?? '')
                  setError(false)
                  setEditing(true)
                }}
              >
                <Pencil />
                {t('auto.components.mobile.PairedMobileDeviceMenu.rename', 'Rename')}
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!device.nickname} onSelect={() => void save(null)}>
                <RotateCcw />
                {t('auto.components.mobile.PairedMobileDeviceMenu.reset', 'Reset name')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem
            variant="destructive"
            onSelect={onRevoke}
            aria-label={t('auto.components.mobile.MobileHero.34f878d04f', 'Revoke {{value0}}', {
              value0: device.name
            })}
          >
            <Trash2 />
            {t('auto.components.mobile.MobileHero.f9cbf4bb53', 'Revoke device')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={editing}
        onOpenChange={(open) => {
          if (!saving) {
            setEditing(open)
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          busy={saving}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            triggerRef.current?.focus()
          }}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              void save(value)
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {t('auto.components.mobile.PairedMobileDeviceMenu.title', 'Rename device')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'auto.components.mobile.PairedMobileDeviceMenu.description',
                  'This name is shown only on this computer. Leave it blank to use the default device name.'
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor={inputId}>
                {t('auto.components.sidebar.HostRenameDialog.3c4d5e6f7a', 'Display name')}
              </Label>
              <Input
                id={inputId}
                autoFocus
                maxLength={64}
                aria-invalid={error}
                aria-describedby={error ? `${inputId}-error` : undefined}
                value={value}
                disabled={saving}
                placeholder={device.detectedName ?? device.name}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.nativeEvent.isComposing) {
                    event.preventDefault()
                  }
                }}
              />
              {error && (
                <p id={`${inputId}-error`} role="alert" className="text-destructive text-xs">
                  {t(
                    'auto.components.mobile.PairedMobileDeviceMenu.saveFailed',
                    'Could not save the device name. Try again.'
                  )}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                {t('auto.components.sidebar.HostRenameDialog.5e6f7a8b9c', 'Cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('auto.components.sidebar.HostRenameDialog.6f7a8b9c0d', 'Save')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
