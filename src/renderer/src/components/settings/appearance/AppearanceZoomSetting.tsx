import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { ShortcutHintList } from './AppearanceShortcutHintList'
import { UIZoomControl } from './UIZoomControl'
import { getZoomEntries } from './appearance-search'

export function AppearanceZoomSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const zoomInKeyCombos = useShortcutKeyComboDetails('zoom.in')
  const zoomOutKeyCombos = useShortcutKeyComboDetails('zoom.out')
  // getZoomEntries is empty in paired browsers, where UI zoom is desktop-only.
  const zoomEntry = getZoomEntries()[0]
  if (!zoomEntry) {
    return null
  }

  return (
    <SearchableSetting
      title={t('auto.components.settings.AppearancePane.173edfb768', 'UI zoom')}
      description={zoomEntry.description}
      keywords={zoomEntry.keywords}
      forceVisible={forceVisible}
    >
      <SettingsRow
        label={t('auto.components.settings.AppearancePane.173edfb768', 'UI zoom')}
        // Explain the shortcut and terminal exception; the zoom buttons already explain scaling.
        description={
          <>
            <ShortcutHintList combos={zoomInKeyCombos} /> /{' '}
            <ShortcutHintList combos={zoomOutKeyCombos} />{' '}
            {t(
              'auto.components.settings.AppearancePane.ef89200c1f',
              'when not in a terminal pane.'
            )}
          </>
        }
        control={<UIZoomControl />}
      />
    </SearchableSetting>
  )
}
