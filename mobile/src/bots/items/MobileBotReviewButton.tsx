import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileBotTextButton } from '../MobileBotTextButton'

export function MobileBotReviewButton({
  available,
  onPress
}: {
  available: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  return available ? (
    <MobileBotTextButton label={t('bots.needs.review', 'Review requests')} onPress={onPress} />
  ) : null
}
