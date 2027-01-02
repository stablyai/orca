import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { GhosttyDiscoveryRow } from './GhosttyDiscoveryRow'
import { useTranslate } from '@/i18n/use-translate'
import { ThemeSlotControl, useThemeLooks } from './ThemeLookGallery'
import { ThemeLookCarousel, openThemePluginDirectory } from './ThemeLookCarousel'
import { ThemeModeControl } from './ThemeModeControl'
import { themeLookSettingsUpdate } from './onboarding-theme-look-settings'
import { useSystemPrefersDark } from '@/hooks/theme/use-system-prefers-dark'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { ThemeLook, ThemeLookBase } from './onboarding-theme-looks'
import { useGhosttyImport } from './use-ghostty-import'

type ThemeStepProps = {
  theme: GlobalSettings['theme']
  onThemeChange: (theme: GlobalSettings['theme']) => void
  settings: GlobalSettings | null
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  /** Settings as the step found them; each pick replaces only its own mode's slot from here. */
  lookBaseline: GlobalSettings | null
  onLookBaselineChange: (settings: GlobalSettings) => void
}

function applyOnboardingThemeSelection(
  id: GlobalSettings['theme'],
  onThemeChange: (theme: GlobalSettings['theme']) => void,
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
): void {
  onThemeChange(id)
  // Persist immediately so later onboarding setting writes cannot reapply the old theme.
  void updateSettings({ theme: id })
}

export function ThemeStep({
  theme,
  onThemeChange,
  settings,
  updateSettings,
  lookBaseline,
  onLookBaselineChange
}: ThemeStepProps) {
  const t = useTranslate()
  const { discovery, importing, importGhostty } = useGhosttyImport({
    settings,
    lookBaseline,
    onLookBaselineChange,
    onThemeChange
  })

  const systemPrefersDark = useSystemPrefersDark()
  const osBase: ThemeLookBase = systemPrefersDark ? 'dark' : 'light'
  const [systemSlot, setSystemSlot] = useState<ThemeLookBase | null>(null)
  const { looks, selected, pluginTerminalThemes } = useThemeLooks(settings, lookBaseline)
  // Why a slot picker under System: both looks persist, and only the OS chooses which one shows.
  const base: ThemeLookBase = theme === 'system' ? (systemSlot ?? osBase) : theme

  const pickLook = (look: ThemeLook): void => {
    if (settings && lookBaseline) {
      void updateSettings(
        themeLookSettingsUpdate(look, settings, lookBaseline, pluginTerminalThemes)
      )
    }
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <ThemeLookCarousel
          looks={looks[base]}
          selectedId={selected[base]}
          onPick={pickLook}
          ariaLabel={
            base === 'dark'
              ? t('components.onboarding.theme.looks.darkLooks', 'Dark looks')
              : t('components.onboarding.theme.looks.lightLooks', 'Light looks')
          }
          header={
            <ThemeModeControl
              value={theme}
              onChange={(id) => {
                setSystemSlot(null)
                applyOnboardingThemeSelection(id, onThemeChange, updateSettings)
              }}
            />
          }
          trailingHeader={
            theme === 'system' ? (
              <ThemeSlotControl value={base} osBase={osBase} onChange={setSystemSlot} />
            ) : undefined
          }
        />

        <div className="px-0.5">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            onClick={openThemePluginDirectory}
          >
            {t('components.onboarding.theme.looks.browseThemePlugins', 'Browse theme plugins')}
            <ExternalLink className="size-3" />
          </button>
        </div>
      </div>

      <GhosttyDiscoveryRow
        discovery={discovery}
        importing={importing}
        disabled={!settings}
        onImport={importGhostty}
      />
    </div>
  )
}
