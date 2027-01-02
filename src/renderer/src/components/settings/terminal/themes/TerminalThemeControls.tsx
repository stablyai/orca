import type React from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { TerminalThemeSlot } from '#shared/terminal-themes/terminal-color-overrides'
import {
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { searchKeywords } from '../../search/settings-search-keywords'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { TerminalSettingsPreview } from '../appearance/TerminalSettingsPreview'
import { ThemePicker } from './TerminalThemePicker'
import { TERMINAL_THEME_MODE_SETTING_ID } from './terminal-theme-search'

// The theme controls that look the same for this computer and for a remote host.

export function TerminalThemeModeSetting({
  target,
  onTargetChange
}: {
  target: TerminalThemeSlot
  onTargetChange: (target: TerminalThemeSlot) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SearchableSetting
      id={TERMINAL_THEME_MODE_SETTING_ID}
      title={t('auto.components.settings.TerminalThemeSections.2318e07c68', 'Theme mode')}
      keywords={searchKeywords(
        [
          ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
          ['auto.components.settings.terminal.search.0ce176909a', 'theme'],
          ['auto.components.settings.terminal.search.f785374072', 'dark'],
          ['auto.components.settings.terminal.search.411229c636', 'light']
        ],
        t
      )}
      forceVisible
    >
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground">
          {t('auto.components.settings.TerminalThemeSections.2318e07c68', 'Theme mode')}
        </p>
        <SettingsSegmentedControl
          value={target}
          onChange={onTargetChange}
          ariaLabel={t(
            'auto.components.settings.TerminalThemeSections.target_aria',
            'Terminal theme mode'
          )}
          equalWidth
          options={[
            {
              value: 'dark',
              label: t('auto.components.settings.TerminalThemeSections.target_dark', 'Dark')
            },
            {
              value: 'light',
              label: t('auto.components.settings.TerminalThemeSections.target_light', 'Light')
            }
          ]}
        />
      </div>
    </SearchableSetting>
  )
}

export function MatchDarkModeSetting({
  description,
  checked,
  disabled,
  onChange
}: {
  description: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const title = t(
    'auto.components.settings.TerminalThemeSections.match_dark_mode',
    'Match dark mode'
  )
  return (
    <SearchableSetting
      title={title}
      keywords={searchKeywords(
        [
          ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
          ['auto.components.settings.terminal.search.da864e6cec', 'light mode'],
          ['auto.components.settings.terminal.search.0ce176909a', 'theme'],
          [
            'auto.components.settings.terminal.search.match_dark_mode_title',
            'Match dark mode',
            { aliases: ['match dark'] }
          ]
        ],
        t
      )}
      forceVisible
    >
      <SettingsSwitchRow
        label={title}
        description={description}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
    </SearchableSetting>
  )
}

/** Folds its content away while light mode just follows the dark theme. */
export function FoldingThemeControls({
  open,
  children
}: {
  open: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'grid overflow-hidden transition-[grid-template-rows] duration-200 ease-out',
        open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
      )}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        className={cn(
          'min-h-0 transition-[opacity,transform] duration-150 ease-out',
          open ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-1 opacity-0'
        )}
      >
        {children}
      </div>
    </div>
  )
}

export function TerminalThemePickerSetting({
  target,
  ...picker
}: { target: TerminalThemeSlot } & Omit<
  ComponentProps<typeof ThemePicker>,
  'label' | 'description'
>): React.JSX.Element {
  const t = useTranslate()
  const isLightTarget = target === 'light'
  const title = isLightTarget
    ? t('auto.components.settings.TerminalThemeSections.3d91303d0d', 'Light theme')
    : t('auto.components.settings.TerminalThemeSections.44a006ab99', 'Dark theme')
  const description = isLightTarget
    ? t(
        'auto.components.settings.TerminalThemeSections.d56af60e6f',
        'Choose the theme used when Orca is in light mode.'
      )
    : t(
        'auto.components.settings.TerminalThemeSections.7add204bd5',
        'Choose the terminal theme used in dark mode.'
      )

  return (
    <SearchableSetting
      title={title}
      description={description}
      keywords={searchKeywords(
        [
          ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
          ['auto.components.settings.terminal.search.0ce176909a', 'theme'],
          ['auto.components.settings.terminal.search.f785374072', 'dark'],
          ['auto.components.settings.terminal.search.411229c636', 'light'],
          ['auto.components.settings.terminal.search.7718d70356', 'preview']
        ],
        t
      )}
      forceVisible
    >
      <ThemePicker label={title} description={description} {...picker} />
    </SearchableSetting>
  )
}

export function TerminalThemePreview({
  target,
  ...preview
}: { target: TerminalThemeSlot } & Pick<
  ComponentProps<typeof TerminalSettingsPreview>,
  'settings' | 'systemPrefersDark' | 'previewFontFamily'
>): React.JSX.Element {
  const t = useTranslate()
  const isLightTarget = target === 'light'
  return (
    <TerminalSettingsPreview
      title={
        isLightTarget
          ? t('auto.components.settings.TerminalThemeSections.2a11e028ff', 'Light mode preview')
          : t('auto.components.settings.TerminalThemeSections.3ebb499929', 'Dark mode preview')
      }
      description={
        isLightTarget
          ? t(
              'auto.components.settings.TerminalThemeSections.light_preview_description',
              'Shows the effective light terminal appearance.'
            )
          : t(
              'auto.components.settings.TerminalThemeSections.dark_preview_description',
              'Shows the effective dark terminal appearance.'
            )
      }
      {...preview}
      modeOverride={target}
    />
  )
}
