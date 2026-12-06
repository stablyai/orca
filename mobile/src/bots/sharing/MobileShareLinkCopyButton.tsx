// A share link's copy action: the copy icon alone, named for screen readers.
import { Copy } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { IconButton } from '../../ui/components/IconButton'

export function MobileShareLinkCopyButton(props: { onPress: () => void }) {
  const t = useMobileTranslation()
  return (
    <IconButton
      icon={Copy}
      accessibilityLabel={t('bots.share.copyLink', 'Copy link')}
      onPress={() => props.onPress()}
    />
  )
}
