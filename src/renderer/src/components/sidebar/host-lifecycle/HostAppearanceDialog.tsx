import React, { useState } from 'react'
import {
  DEFAULT_HOST_SIDEBAR_APPEARANCE,
  HOST_SIDEBAR_DISPLAY_MODES,
  HOST_SIDEBAR_ICON_NAMES,
  getHostSidebarAppearance,
  type HostSidebarDisplayMode,
  type HostSidebarIconName
} from '../../../../../shared/execution-host/appearance/host-sidebar-appearance'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import {
  applyHostAppearance,
  clearHostAppearance,
  getHostDisplayLabelOverride
} from './host-rename-remove'
import { HostSidebarIcon } from './HostSidebarIcon'

const ICON_LABELS: Record<HostSidebarIconName, string> = {
  server: 'Server',
  laptop: 'Laptop',
  monitor: 'Monitor',
  cloud: 'Cloud'
}

const MODE_LABELS: Record<HostSidebarDisplayMode, string> = {
  default: 'Default',
  'icon-label': 'Icon and name',
  'name-only': 'Name only',
  'icon-only': 'Icon only'
}

export function HostAppearanceDialog({
  open,
  onOpenChange,
  hostId,
  derivedLabel
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  derivedLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const savedLabel = getHostDisplayLabelOverride(settings, hostId) ?? ''
  const savedAppearance = getHostSidebarAppearance(settings, hostId)
  const [draft, setDraft] = useState({ label: savedLabel, ...savedAppearance })
  const [seededFor, setSeededFor] = useState({ open, savedLabel, ...savedAppearance })

  if (
    seededFor.open !== open ||
    seededFor.savedLabel !== savedLabel ||
    seededFor.icon !== savedAppearance.icon ||
    seededFor.displayMode !== savedAppearance.displayMode
  ) {
    setSeededFor({ open, savedLabel, ...savedAppearance })
    if (open) {
      setDraft({ label: savedLabel, ...savedAppearance })
    }
  }

  const submit = (): void => {
    void updateSettings({
      hostSettingOverrides: applyHostAppearance(settings, hostId, draft.label, draft)
    })
    onOpenChange(false)
  }

  const reset = (): void => {
    void updateSettings({ hostSettingOverrides: clearHostAppearance(settings, hostId) })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t('auto.components.sidebar.HostAppearanceDialog.title', 'Host appearance')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.sidebar.HostAppearanceDialog.description',
              'This identity is stored on this computer for this host. Connection settings stay unchanged.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="host-appearance-label">
              {t('auto.components.sidebar.HostAppearanceDialog.displayName', 'Display name')}
            </Label>
            <Input
              id="host-appearance-label"
              value={draft.label}
              placeholder={derivedLabel}
              onChange={(event) =>
                setDraft((current) => ({ ...current, label: event.target.value }))
              }
            />
          </div>
          <div className="space-y-2">
            <Label>{t('auto.components.sidebar.HostAppearanceDialog.icon', 'Icon')}</Label>
            <div className="flex flex-wrap gap-2">
              {HOST_SIDEBAR_ICON_NAMES.map((icon) => (
                <button
                  key={icon}
                  type="button"
                  aria-label={ICON_LABELS[icon]}
                  aria-pressed={draft.icon === icon}
                  onClick={() => setDraft((current) => ({ ...current, icon }))}
                  className={cn(
                    'inline-flex size-8 items-center justify-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring',
                    draft.icon === icon &&
                      'bg-accent ring-2 ring-foreground/80 ring-offset-1 ring-offset-background'
                  )}
                >
                  <HostSidebarIcon name={icon} className="size-4" />
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-2">
            <Label>{t('auto.components.sidebar.HostAppearanceDialog.display', 'Display')}</Label>
            <div className="grid grid-cols-2 gap-2">
              {HOST_SIDEBAR_DISPLAY_MODES.map((displayMode) => (
                <Button
                  key={displayMode}
                  type="button"
                  variant={draft.displayMode === displayMode ? 'secondary' : 'outline'}
                  size="sm"
                  aria-pressed={draft.displayMode === displayMode}
                  onClick={() => setDraft((current) => ({ ...current, displayMode }))}
                >
                  {t(
                    `auto.components.sidebar.HostAppearanceDialog.mode.${displayMode}`,
                    MODE_LABELS[displayMode]
                  )}
                </Button>
              ))}
            </div>
            {draft.displayMode === 'icon-only' ? (
              <p className="text-xs text-muted-foreground">
                {t(
                  'auto.components.sidebar.HostAppearanceDialog.iconOnlyHint',
                  'The host name remains available to screen readers and on hover.'
                )}
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            disabled={
              !savedLabel &&
              savedAppearance.icon === DEFAULT_HOST_SIDEBAR_APPEARANCE.icon &&
              savedAppearance.displayMode === DEFAULT_HOST_SIDEBAR_APPEARANCE.displayMode
            }
            onClick={reset}
          >
            {t('auto.components.sidebar.HostAppearanceDialog.reset', 'Reset to default')}
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('auto.components.sidebar.HostAppearanceDialog.cancel', 'Cancel')}
            </Button>
            <Button type="button" onClick={submit}>
              {t('auto.components.sidebar.HostAppearanceDialog.save', 'Save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
