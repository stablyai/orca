import { useContext } from 'react'
import type { LucideIcon } from 'lucide-react-native'
import { ArrowUpRight } from 'lucide-react-native'
import { LIST_LEADING_INSET, ListRow } from '../components/list/ListGroup'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { OpenSettingsPageContext } from './open-settings-page'
import { SettingsSection } from './settings-screen-frame'

export type MobileSettingsMenuItem = {
  id: string
  label: string
  icon: LucideIcon
  onPress: () => void
  /** The page it opens, to light the row while that stands beside the list. */
  route?: string
  /** The page's current choice, e.g. Dark on Appearance. */
  value?: string
  /** Leaves the app, so the row ends in ↗ instead of a chevron. */
  external?: boolean
}

// Terminal's own pages are part of it.
const isOpen = (route: string, open: string | null): boolean =>
  open === route || (route === '/terminal-settings' && open?.startsWith('/terminal-') === true)

export function MobileSettingsSection({
  items,
  first = false
}: {
  items: MobileSettingsMenuItem[]
  first?: boolean
}) {
  const colors = useMobileColors()
  const open = useContext(OpenSettingsPageContext)
  return (
    <SettingsSection first={first} separatorInset={LIST_LEADING_INSET}>
      {items.map(({ id, label, icon: Icon, onPress, value, external, route }) => (
        <ListRow
          key={id}
          title={label}
          value={value}
          leading={<Icon size={18} color={colors.textSecondary} />}
          selected={route !== undefined && isOpen(route, open)}
          navigates={!external}
          accessory={
            external ? (
              <ArrowUpRight size={15} color={colors.textMuted} strokeWidth={2.2} />
            ) : undefined
          }
          onPress={onPress}
        />
      ))}
    </SettingsSection>
  )
}
