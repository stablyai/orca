import type React from 'react'
import { Monitor, Moon, Sun } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SettingsSegmentedControl } from '../settings/form-controls/SettingsFormControls'

/** The step's primary choice: System, Dark, or Light. */
export function ThemeModeControl({
  value,
  onChange
}: {
  value: GlobalSettings['theme']
  onChange: (theme: GlobalSettings['theme']) => void
}): React.JSX.Element {
  const t = useTranslate()
  const themes: {
    id: GlobalSettings['theme']
    label: string
    hint: string
    icon: typeof Monitor
  }[] = [
    {
      id: 'system',
      label: t('auto.components.onboarding.ThemeStep.827ea7b4a2', 'System'),
      hint: t('components.onboarding.theme.hints.system', 'Match OS'),
      icon: Monitor
    },
    {
      id: 'dark',
      label: t('auto.components.onboarding.ThemeStep.fa7b673ea9', 'Dark'),
      hint: t('components.onboarding.theme.hints.dark', 'Easy on the eyes'),
      icon: Moon
    },
    {
      id: 'light',
      label: t('auto.components.onboarding.ThemeStep.ad192706e6', 'Light'),
      hint: t('components.onboarding.theme.hints.light', 'Bright & crisp'),
      icon: Sun
    }
  ]
  return (
    <SettingsSegmentedControl
      ariaLabel={t('components.onboarding.theme.looks.colorMode', 'Color mode')}
      value={value}
      onChange={onChange}
      size="sm"
      wrap={false}
      overlayTooltip
      options={themes.map(({ id, label, hint, icon: Icon }) => ({
        value: id,
        label: (
          <span className="flex items-center gap-1.5 whitespace-nowrap">
            <Icon className="size-3.5 shrink-0" />
            <span>{label}</span>
          </span>
        ),
        ariaLabel: `${label} · ${hint}`,
        tooltip: hint
      }))}
    />
  )
}
