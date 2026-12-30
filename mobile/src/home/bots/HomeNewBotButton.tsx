import { Plus, Users } from 'lucide-react-native'
import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

/** The Bots header's +: a new bot or a new group. Dimmed while no connected computer takes either. */
export function HomeNewBotButton(props: { onNewBot?: () => void; onNewGroup?: () => void }) {
  const t = useMobileTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const anchorRef = useRef<HostInstance>(null)
  const actions: ActionSheetAction[] = []
  if (props.onNewBot) {
    actions.push({
      id: 'new-bot',
      label: t('bots.section.newBot', 'New bot'),
      icon: MobileBotFaceIcon,
      closeBeforePress: true,
      onPress: props.onNewBot
    })
  }
  if (props.onNewGroup) {
    actions.push({
      id: 'new-group',
      label: t('bots.groups.newGroup', 'New group'),
      icon: Users,
      closeBeforePress: true,
      onPress: props.onNewGroup
    })
  }
  const only = actions.length === 1 ? actions[0] : undefined
  return (
    <>
      <NavBarButton
        ref={anchorRef}
        icon={Plus}
        accessibilityLabel={only?.label ?? t('home.bots.new', 'New bot or group')}
        active={menuOpen}
        disabled={actions.length === 0}
        // With one choice, + opens it straight away instead of a one-row menu.
        onPress={only?.onPress ?? (() => setMenuOpen(true))}
      />
      <PullDownMenu
        visible={menuOpen}
        anchorRef={anchorRef}
        groups={[actions]}
        onClose={() => setMenuOpen(false)}
      />
    </>
  )
}
