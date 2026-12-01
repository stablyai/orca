import React, { useState } from 'react'
import { Sparkles } from 'lucide-react'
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
import { ColorPicker } from '@/components/ui/color-picker'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getHostSettingOverride } from '../../../../../shared/execution-host/host-setting-overrides'
import { sanitizeHostMonogram } from '../../../../../shared/execution-host/appearance/host-monogram'
import { explicitHostMarkColor } from '../../../../../shared/execution-host/appearance/host-mark-appearance'
import {
  DEFAULT_REPO_BADGE_COLOR,
  REPO_COLORS
} from '../../../../../shared/repository/appearance/repo-badge-color'
import {
  applyHostMarkColor,
  applyHostMonogram,
  clearHostMark
} from '../host-lifecycle/host-rename-remove'
import { HostMark } from './HostMark'
import { useHostAutoMarkColor, useHostMarkAppearances } from './host-mark-appearances'

const AUTO_SWATCH_STOPS = [...REPO_COLORS.slice(1), REPO_COLORS[1]].join(', ')

/** Pick a host's tile color and initial. Colors apply immediately, like the project picker. */
export function HostMarkDialog({
  open,
  onOpenChange,
  hostId,
  label
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  label: string
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Mounted only while open: every host row renders a dialog, but none should resolve marks. */}
      {open ? (
        <HostMarkDialogContent onOpenChange={onOpenChange} hostId={hostId} label={label} />
      ) : null}
    </Dialog>
  )
}

function HostMarkDialogContent({
  onOpenChange,
  hostId,
  label
}: {
  onOpenChange: (open: boolean) => void
  hostId: ExecutionHostId
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const autoColor = useHostAutoMarkColor(hostId) ?? DEFAULT_REPO_BADGE_COLOR
  const resolvedMonogram = useHostMarkAppearances().get(hostId)?.monogram ?? '?'

  // Why: neutral means Automatic to the resolver; the preview must not show a gray the host never uses.
  const savedColor = explicitHostMarkColor(getHostSettingOverride(settings, hostId, 'markColor'))
  const savedMonogram = getHostSettingOverride(settings, hostId, 'monogram') ?? ''
  const selectedColor = savedColor ?? DEFAULT_REPO_BADGE_COLOR
  const [draftMonogram, setDraftMonogram] = useState(savedMonogram)

  const applyColor = (color: string): void => {
    void updateSettings({ hostSettingOverrides: applyHostMarkColor(settings, hostId, color) })
  }

  const applyMonogram = (value: string): void => {
    void updateSettings({ hostSettingOverrides: applyHostMonogram(settings, hostId, value) })
  }

  const reset = (): void => {
    setDraftMonogram('')
    void updateSettings({ hostSettingOverrides: clearHostMark(settings, hostId) })
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>
          {t('auto.components.sidebar.HostMarkDialog.title', 'Host appearance')}
        </DialogTitle>
        <DialogDescription>
          {t(
            'auto.components.sidebar.HostMarkDialog.description',
            'This color is shown only on this computer. Automatic keeps this host distinct from the others.'
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <HostMark
            mark={{
              color: savedColor ?? autoColor ?? DEFAULT_REPO_BADGE_COLOR,
              monogram: sanitizeHostMonogram(draftMonogram) ?? resolvedMonogram
            }}
            className="size-8 text-base"
          />
          <span className="truncate text-sm font-medium">{label}</span>
        </div>
        <div className="space-y-2">
          <Label>{t('auto.components.sidebar.HostMarkDialog.color', 'Color')}</Label>
          <div className="flex flex-wrap items-center gap-2">
            {REPO_COLORS.map((color) => {
              // Neutral is the stored default, which means "pick a distinct color for me".
              const isAuto = color === DEFAULT_REPO_BADGE_COLOR
              const swatchLabel = isAuto
                ? t('auto.components.sidebar.HostMarkDialog.autoColor', 'Automatic color')
                : t('auto.components.sidebar.HostMarkDialog.pickColor', 'Use {{value0}} color', {
                    value0: color
                  })
              return (
                <button
                  key={color}
                  type="button"
                  onClick={() => applyColor(isAuto ? '' : color)}
                  aria-label={swatchLabel}
                  aria-pressed={selectedColor === color}
                  className={cn(
                    'inline-flex size-7 items-center justify-center rounded-[4px] outline-none transition-all',
                    'focus-visible:ring-[3px] focus-visible:ring-ring/50',
                    isAuto &&
                      'border border-dashed border-muted-foreground/60 text-muted-foreground',
                    selectedColor === color
                      ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background'
                      : 'hover:ring-1 hover:ring-muted-foreground hover:ring-offset-2 hover:ring-offset-background'
                  )}
                  style={
                    isAuto
                      ? {
                          backgroundImage: `radial-gradient(circle, ${autoColor} 30%, transparent 33%), conic-gradient(${AUTO_SWATCH_STOPS})`
                        }
                      : { backgroundColor: color }
                  }
                >
                  {isAuto ? <Sparkles className="size-3.5" /> : null}
                </button>
              )
            })}
            <ColorPicker
              value={selectedColor}
              onChange={applyColor}
              selected={savedColor !== null}
              label={t('auto.components.sidebar.HostMarkDialog.customColor', 'Custom color')}
              triggerLabel={t('auto.components.sidebar.HostMarkDialog.custom', 'Custom')}
              showHexInTrigger={savedColor !== null}
            />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="host-mark-monogram">
            {t('auto.components.sidebar.HostMarkDialog.monogram', 'Initial')}
          </Label>
          <Input
            id="host-mark-monogram"
            value={draftMonogram}
            placeholder={resolvedMonogram}
            onChange={(event) => {
              const next = sanitizeHostMonogram(event.target.value) ?? ''
              setDraftMonogram(next)
              applyMonogram(next)
            }}
          />
        </div>
      </div>
      <DialogFooter className="sm:justify-between">
        <Button
          type="button"
          variant="ghost"
          disabled={!savedColor && !savedMonogram}
          onClick={reset}
        >
          {t('auto.components.sidebar.HostMarkDialog.reset', 'Reset to automatic')}
        </Button>
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          {t('auto.components.sidebar.HostMarkDialog.done', 'Done')}
        </Button>
      </DialogFooter>
    </DialogContent>
  )
}
