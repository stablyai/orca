import { useEffect, useRef, useState } from 'react'
import { Loader2, RotateCw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  GPU_PREFERENCES,
  normalizeGpuPreference,
  type GpuPreference,
  type GpuPreferenceStatus
} from '../../../../../shared/settings/gpu-preference'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getAdvancedSearchEntry } from './advanced-search'

type GpuPreferenceSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function GpuPreferenceSetting({
  settings,
  updateSettings
}: GpuPreferenceSettingProps): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const preference = normalizeGpuPreference(settings.gpuPreference)
  const initialPreferenceRef = useRef(preference)
  const [relaunching, setRelaunching] = useState(false)
  const [status, setStatus] = useState<GpuPreferenceStatus | null>(null)
  const activeGpuName = status?.activeGpuName ?? null
  // Compare with what this process launched with, so a remount still shows a pending change;
  // a safe-graphics launch (launchedWith null) ignores the setting, so a restart would not apply it.
  const restartRequired = status
    ? status.launchedWith !== null && preference !== status.launchedWith
    : preference !== initialPreferenceRef.current
  const entry = getAdvancedSearchEntry().gpuPreference

  useEffect(() => {
    let cancelled = false
    void window.api.app
      .getGpuPreferenceStatus?.()
      .then((next) => {
        if (!cancelled) {
          setStatus(next)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const optionLabel = (option: GpuPreference): string => {
    switch (option) {
      case 'auto':
        return t('settings.gpuPreference.optionAuto', 'Automatic (system default)')
      case 'low-power':
        return t('settings.gpuPreference.optionLowPower', 'Power saving (integrated GPU)')
      case 'high-performance':
        return t('settings.gpuPreference.optionHighPerformance', 'High performance (discrete GPU)')
    }
  }

  const handleRelaunch = (): void => {
    setRelaunching(true)
    void window.api.app.relaunch().catch((error) => {
      console.error('[settings] failed to relaunch for GPU preference:', error)
      if (mountedRef.current) {
        setRelaunching(false)
      }
    })
  }

  return (
    <SearchableSetting
      title={entry.title}
      description={entry.description}
      keywords={entry.keywords}
      className="space-y-2 py-2"
      id="advanced-gpu-preference"
    >
      <SettingsRow
        label={entry.title}
        description={
          <>
            <span className="block">
              {t(
                'settings.gpuPreference.help',
                'Has no effect on computers with a single GPU. Changes apply after Orca restarts.'
              )}
            </span>
            {activeGpuName ? (
              <span className="block">
                {t('settings.gpuPreference.currentlyUsing', 'Currently using: {{name}}', {
                  name: activeGpuName
                })}
              </span>
            ) : null}
          </>
        }
        control={
          <Select
            value={preference}
            onValueChange={(value) =>
              updateSettings({ gpuPreference: normalizeGpuPreference(value) })
            }
          >
            <SelectTrigger size="sm" className="w-64 max-w-full" aria-label={entry.title}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GPU_PREFERENCES.map((option) => (
                <SelectItem key={option} value={option}>
                  {optionLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      {restartRequired ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-border/50 bg-muted/30 px-3 py-2">
          <div className="min-w-0">
            <p className="text-xs font-medium">
              {t('auto.components.settings.AdvancedPane.89958d7edf', 'Restart required')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                'settings.gpuPreference.restartDescription',
                'Orca chooses its graphics processor at startup.'
              )}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleRelaunch}
            disabled={relaunching}
            className="shrink-0 gap-1.5"
          >
            {relaunching ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RotateCw className="size-3.5" />
            )}
            {t('auto.components.settings.AdvancedPane.40b29e0bf3', 'Restart')}
          </Button>
        </div>
      ) : null}
    </SearchableSetting>
  )
}
