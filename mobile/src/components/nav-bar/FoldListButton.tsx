import { PanelLeft } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ListFold } from '../../layout/list-fold'
import { asNavBarButton, NavBarButton } from './NavBarButton'

/** On top of a list with a screen beside it. The tab it is under brings it back. */
export function FoldListButton({ fold }: { fold: ListFold }) {
  const t = useMobileTranslation()
  return (
    <NavBarButton
      icon={PanelLeft}
      accessibilityLabel={t('home.beside.foldList', 'Fold the list away')}
      onPress={fold.toggle}
    />
  )
}
asNavBarButton(FoldListButton)
