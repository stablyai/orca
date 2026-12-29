import { useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { normalizeTerminalAllowedLinkSchemes } from '#shared/terminal/links/terminal-app-scheme-links'
import { Input } from '../../ui/input'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getTerminalLinkSchemesSearchKeywords } from './platform/terminal-advanced-platform-search'
import { useTranslate } from '@/i18n/use-translate'

type TerminalLinkSchemesSettingProps = {
  settings: Pick<GlobalSettings, 'terminalAllowedLinkSchemes'>
  updateSettings: (updates: Partial<GlobalSettings>) => void
}

export function TerminalLinkSchemesSetting({
  settings,
  updateSettings
}: TerminalLinkSchemesSettingProps): React.JSX.Element {
  const t = useTranslate()
  const label = t('settings.terminal.linkSchemes.label', 'Link schemes')
  const description = t(
    'settings.terminal.linkSchemes.description',
    'Plain-text links with these schemes, such as s3://, open in another app after Orca asks.'
  )
  const [draft, setDraft] = useState((settings.terminalAllowedLinkSchemes ?? []).join(', '))
  return (
    <SearchableSetting
      title={label}
      description={description}
      keywords={getTerminalLinkSchemesSearchKeywords(t)}
    >
      <SettingsRow
        label={label}
        description={description}
        control={
          <Input
            aria-label={label}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              const schemes = normalizeTerminalAllowedLinkSchemes(e.target.value.split(/[\s,]+/))
              updateSettings({ terminalAllowedLinkSchemes: schemes.length ? schemes : undefined })
            }}
            placeholder={t('settings.terminal.linkSchemes.placeholder', 's3, obsidian')}
            variant="code"
            spellCheck={false}
            className="w-56"
          />
        }
      />
    </SearchableSetting>
  )
}
