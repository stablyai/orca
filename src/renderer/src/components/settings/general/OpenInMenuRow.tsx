import type React from 'react'
import { useRef, useState } from 'react'
import { Image, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { openInAppIconPickFailure } from '../../../../../shared/editor/launch/open-in-app-icon-pick'
import type { OpenInApplication } from '../../../../../shared/ui-chrome/ui-chrome-types'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { encodeBrowserImageBytesToOpenInIconPng } from '@/lib/files/os-open/open-in-app-icon-encode'
import { getOpenInAppPreset, OpenInApplicationIcon } from '@/lib/files/os-open/open-in-app-catalog'
import { useTranslate } from '@/i18n/use-translate'
import { openInAppIconPickFailureText } from './open-in-app-icon-pick-failure-text'

async function pickAndApplyOpenInAppIcon({
  requestId,
  mountedRef,
  iconPickRequestIdRef,
  importFailedMessage,
  onIconChange,
  onSettled
}: {
  requestId: number
  mountedRef: { readonly current: boolean }
  iconPickRequestIdRef: { readonly current: number }
  importFailedMessage: string
  onIconChange: (iconDataUrl: string | undefined) => void
  onSettled: () => void
}): Promise<void> {
  const isCurrent = (): boolean => mountedRef.current && iconPickRequestIdRef.current === requestId
  try {
    const result = await window.api.shell.pickOpenInAppIcon()
    if (!result || !isCurrent()) {
      return
    }
    if ('error' in result) {
      toast.error(openInAppIconPickFailureText(result))
      return
    }
    const dataUrl =
      'dataUrl' in result
        ? result.dataUrl
        : await encodeBrowserImageBytesToOpenInIconPng(
            result.pendingImage.bytes,
            result.pendingImage.mimeType
          )
    if (!isCurrent()) {
      return
    }
    if (!dataUrl) {
      toast.error(openInAppIconPickFailureText(openInAppIconPickFailure('undecodable')))
      return
    }
    onIconChange(dataUrl)
  } catch (error) {
    if (isCurrent()) {
      toast.error(error instanceof Error ? error.message : importFailedMessage)
    }
  } finally {
    if (isCurrent()) {
      onSettled()
    }
  }
}

export function OpenInMenuRow({
  application,
  editing,
  onEditToggle,
  onRemove,
  onChange,
  onIconChange,
  onCommit
}: {
  application: OpenInApplication
  editing: boolean
  onEditToggle: () => void
  onRemove: () => void
  onChange: (updates: Pick<OpenInApplication, 'label' | 'command'>) => void
  onIconChange: (iconDataUrl: string | undefined) => void
  onCommit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [pickingIcon, setPickingIcon] = useState(false)
  const iconPickRequestIdRef = useRef(0)
  const preset = getOpenInAppPreset(application)
  const isPreset =
    preset !== null &&
    (application.id === preset.id ||
      application.label.trim().toLowerCase() === preset.label.toLowerCase())
  const hasCustomIcon = Boolean(application.iconDataUrl)

  const handleUploadIcon = (): void => {
    const requestId = iconPickRequestIdRef.current + 1
    iconPickRequestIdRef.current = requestId
    setPickingIcon(true)
    void pickAndApplyOpenInAppIcon({
      requestId,
      mountedRef,
      iconPickRequestIdRef,
      importFailedMessage: t('settings.openInApp.icon.importFailed', 'Failed to import app icon'),
      onIconChange,
      onSettled: () => setPickingIcon(false)
    })
  }

  const handleResetIcon = (): void => {
    iconPickRequestIdRef.current += 1
    setPickingIcon(false)
    onIconChange(undefined)
  }

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/50 bg-background/50">
          <OpenInApplicationIcon application={application} size={16} />
        </div>

        <div className="min-w-0 flex-1 sm:min-w-[12rem]">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium leading-none">
              {application.label.trim() ||
                t('auto.components.settings.OpenInMenuSetting.f79084947b', 'New app')}
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-2xs text-muted-foreground">
            {application.command.trim() ||
              t('auto.components.settings.OpenInMenuSetting.3743ed080c', 'Set command')}
          </div>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost-muted-disclosure"
            size="icon-toolbar"
            onClick={onEditToggle}
            title={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-label={
              editing
                ? t('auto.components.settings.OpenInMenuSetting.494ed535cd', 'Collapse app details')
                : t('auto.components.settings.OpenInMenuSetting.af7d1c3656', 'Edit app')
            }
            aria-expanded={editing}
          >
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost-muted-destructive"
            size="icon-toolbar"
            onClick={onRemove}
            title={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
            aria-label={t('auto.components.settings.OpenInMenuSetting.a261931d29', 'Remove app')}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>

      {editing && (
        <div className="mt-3 space-y-3 pl-10">
          <div
            className={
              isPreset
                ? 'grid grid-cols-1 gap-2'
                : 'grid grid-cols-1 gap-2 sm:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)]'
            }
          >
            {!isPreset && (
              <div className="space-y-1">
                <Label variant="settings">
                  {t('auto.components.settings.OpenInMenuSetting.e1fc0085c6', 'Menu label')}
                </Label>
                <Input
                  value={application.label}
                  placeholder={t(
                    'auto.components.settings.OpenInMenuSetting.3ebe650f74',
                    'App name'
                  )}
                  onChange={(event) =>
                    onChange({ label: event.target.value, command: application.command })
                  }
                  onBlur={onCommit}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      onCommit()
                      event.currentTarget.blur()
                    }
                  }}
                />
              </div>
            )}
            <div className="space-y-1">
              <Label variant="settings">
                {t('auto.components.settings.OpenInMenuSetting.ba1422ee07', 'Terminal command')}
              </Label>
              <Input
                value={application.command}
                placeholder={t('auto.components.settings.OpenInMenuSetting.810ef39b56', 'cursor')}
                spellCheck={false}
                variant="code"
                onChange={(event) =>
                  onChange({ label: application.label, command: event.target.value })
                }
                onBlur={onCommit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    onCommit()
                    event.currentTarget.blur()
                  }
                }}
              />
              <p className="text-2xs text-muted-foreground">
                {t(
                  'auto.components.settings.OpenInMenuSetting.eb55b87570',
                  'The command you would type in Terminal to open this app.'
                )}
              </p>
            </div>
          </div>

          {(!isPreset || hasCustomIcon) && (
            <div className="space-y-1.5">
              <Label variant="settings">{t('settings.openInApp.icon.label', 'App icon')}</Label>
              <div className="flex flex-wrap items-center gap-2">
                {!isPreset && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pickingIcon}
                    onClick={() => void handleUploadIcon()}
                  >
                    <Image className="size-3.5" />
                    {t('settings.openInApp.icon.upload', 'Upload icon')}
                  </Button>
                )}
                {hasCustomIcon && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={pickingIcon}
                    onClick={handleResetIcon}
                  >
                    <RotateCcw className="size-3.5" />
                    {t('settings.openInApp.icon.reset', 'Reset')}
                  </Button>
                )}
              </div>
              {!isPreset && (
                <p className="text-2xs text-muted-foreground">
                  {t('settings.openInApp.icon.hint', 'PNG, JPEG, WebP, or ICO (2MB max).')}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
