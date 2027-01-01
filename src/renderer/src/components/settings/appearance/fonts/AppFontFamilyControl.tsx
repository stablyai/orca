import type React from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { DEFAULT_APP_FONT_FAMILY } from '#shared/app-lifecycle/appearance/app-font-family'
import { FontAutocomplete } from './FontAutocomplete'

type AppFontFamilyControlProps = {
  ariaLabel: string
  value: string
  suggestions: string[]
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  onRequestSuggestions?: () => void
}

export function AppFontFamilyControl({
  ariaLabel,
  value,
  suggestions,
  updateSettings,
  onRequestSuggestions
}: AppFontFamilyControlProps): React.JSX.Element {
  return (
    <FontAutocomplete
      ariaLabel={ariaLabel}
      value={value}
      suggestions={suggestions}
      placeholder={DEFAULT_APP_FONT_FAMILY}
      // Why blur: the IDE font cannot be empty, so committing per keystroke refilled a cleared field mid-search.
      commitMode="blur"
      fallbackValue={DEFAULT_APP_FONT_FAMILY}
      onRequestSuggestions={onRequestSuggestions}
      onChange={(next) => updateSettings({ appFontFamily: next })}
    />
  )
}
