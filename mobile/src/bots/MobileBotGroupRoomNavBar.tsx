import type { ComponentProps } from 'react'
import { ChevronLeft, Ellipsis } from 'lucide-react-native'
import { ItemsIcon } from '../components/icons/ItemsIcons'
import { NavBar } from '../components/nav-bar/NavBar'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { botGroupNavFaces } from './bot-group-nav-faces'
import type { MobileBotFaceStack } from './avatars/MobileBotFaceStack'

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
      {...botGroupNavFaces(faces, workingCount, t)}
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
