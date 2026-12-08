import { ArrowUpRight } from 'lucide-react-native'
import { Icon, type UiIcon } from '../ui/icon'
import { ListRow } from '../ui/components/ListRow'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { SettingsSection } from './settings-screen-frame'

export type MobileSettingsMenuItem = {
  id: string
  label: string
  icon: UiIcon
  onPress: () => void
  /** The page's current choice, e.g. Dark on Appearance. */
  value?: string
  /** Leaves the app, so the row ends in ↗ instead of a chevron. */
  external?: boolean
}

export function MobileSettingsSection({
  items,
  first = false
}: {
  items: MobileSettingsMenuItem[]
  first?: boolean
}) {
  const colors = useUiColors()
  return (
    <SettingsSection first={first}>
      {items.map(({ id, label, icon, onPress, value, external }) => (
        <ListRow
          key={id}
          title={label}
          value={value}
          leading={{ kind: 'icon', icon }}
          navigates={!external}
          trailing={
            external ? (
              <Icon icon={ArrowUpRight} size={20} color={colors.faintForeground} />
            ) : undefined
          }
          onPress={onPress}
        />
      ))}
    </SettingsSection>
  )
}
