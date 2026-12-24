import type { ComponentProps } from 'react'
import { ChevronLeft, Ellipsis } from 'lucide-react-native'
import { ItemsIcon } from '../components/icons/ItemsIcons'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'

/** The group's picture before its name, a chat avatar's 24pt slot. */
const NAV_FACES = 24

export function MobileBotGroupRoomNavBar({
  name,
  faces,
  workingCount,
  items,
  onBack,
  onMenu
}: {
  name: string | undefined
  faces: ComponentProps<typeof MobileBotFaceStack>['faces']
  workingCount: number
  /** Null on a computer without items. */
  items: { open: boolean; onOpen: () => void } | null
  onBack: () => void
  onMenu: () => void
}) {
  const t = useMobileTranslation()
  return (
    <NavBar
      leading={
        <NavBarButton
          icon={ChevronLeft}
          accessibilityLabel={t('bots.groups.back', 'Back')}
          onPress={onBack}
        />
      }
      title={name ?? t('bots.groups.group', 'Group')}
      titleLeading={
        faces.length > 0 ? <MobileBotFaceStack faces={faces} slot={NAV_FACES} /> : undefined
      }
      subtitle={
        workingCount > 0
          ? t('bots.groups.workingCount', '{{count}} working', { count: workingCount })
          : faces.length > 0
            ? t('bots.groups.memberCount', '{{count}} bots', { count: faces.length })
            : undefined
      }
      trailing={
        <>
          {items ? (
            <NavBarButton
              icon={ItemsIcon}
              active={items.open}
              accessibilityLabel={t('session.header.items', 'Items')}
              onPress={items.onOpen}
            />
          ) : null}
          <NavBarButton
            icon={Ellipsis}
            accessibilityLabel={t('bots.groups.groupActions', 'Group actions')}
            onPress={onMenu}
          />
        </>
      }
    />
  )
}
