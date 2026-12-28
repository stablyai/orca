import { MobileSwitch } from '../../../components/controls/MobileSwitch'
import { ListRow } from '../../../components/list/ListGroup'
import { SmartRailRow } from '../../../components/list/SmartRailRow'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { SettingsSection } from '../../../settings/settings-screen-frame'
import type { TerminalAccessoryLayout } from '../../key-input/terminal-accessory-layout'

/** The key row's Smart rail switch and, where the side rail has room for it, the D-pad's. */
export function TerminalKeyRowSwitchesSection({
  layout,
  hasPad,
  updateLayout
}: {
  layout: TerminalAccessoryLayout
  hasPad: boolean
  updateLayout: (change: (current: TerminalAccessoryLayout) => TerminalAccessoryLayout) => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <SettingsSection>
      <SmartRailRow
        key="smartRail"
        enabled={layout.smartRail === true}
        onChange={(enabled) => updateLayout((current) => ({ ...current, smartRail: enabled }))}
      />
      {hasPad ? (
        <ListRow
          key="directionPad"
          title={t('components.terminalShortcutSettings.showDirectionPad', 'Show D-pad')}
          subtitle={t(
            'components.terminalShortcutSettings.showDirectionPadDescription',
            'Pin the arrow pad in the side rail. Without it, the rail lists the arrow keys.'
          )}
          accessory={
            <MobileSwitch
              accessibilityLabel={t(
                'components.terminalShortcutSettings.showDirectionPad',
                'Show D-pad'
              )}
              value={layout.directionPadEnabled !== false}
              onValueChange={(enabled) =>
                updateLayout((current) => ({ ...current, directionPadEnabled: enabled }))
              }
            />
          }
        />
      ) : null}
    </SettingsSection>
  )
}
