import { MessageSquareText } from 'lucide-react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'

/** Beside Home's list before anything is opened. */
export function NothingBeside() {
  const t = useMobileTranslation()
  return (
    <MobileStateView
      icon={MessageSquareText}
      title={t('home.beside.nothingOpen', 'Nothing open')}
      message={t('home.beside.pickFromList', 'Pick something from the list to open it here.')}
    />
  )
}
