import { useTranslate } from '@/i18n/use-translate'
import {
  useShortcutKeyComboDetails,
  type ShortcutKeyComboDetails
} from '@/lib/keyboard/useShortcutLabel'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { UIZoomControl } from './UIZoomControl'
import { getUiZoomEntries } from './appearance-zoom-search'
import { ShortcutKeyCombo } from '../../ui/ShortcutKeyCombo'
import { translateUnassignedLabel } from '@/i18n/unassigned-label'

export function AppearanceZoomSetting({
  forceVisible
}: {
  forceVisible: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const zoomInKeyCombos = useShortcutKeyComboDetails('zoom.in')
  const zoomOutKeyCombos = useShortcutKeyComboDetails('zoom.out')
  // getUiZoomEntries is empty in paired browsers, where UI zoom is desktop-only.
  const zoomEntry = getUiZoomEntries()[0]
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

function ShortcutHintList({ combos }: { combos: ShortcutKeyComboDetails[] }): React.JSX.Element {
  useTranslate()
  if (combos.length === 0) {
    return <span className="text-xs text-muted-foreground">{translateUnassignedLabel()}</span>
  }
  const primaryCombo = combos[0]

  return (
    <span className="inline-flex items-center align-middle">
      <ShortcutKeyCombo
        keys={primaryCombo.keys}
        doubleTap={primaryCombo.doubleTap}
        className="inline-flex gap-0.5"
        separatorClassName="text-[10px] text-muted-foreground"
      />
    </span>
  )
}
