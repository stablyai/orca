import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { ListRow } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** Sits between the current models and the older ones it reveals, so it stays put when they open. */
export function MoreModelsRow({
  expanded,
  onToggle
}: {
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <ListRow
      title={
        expanded
          ? t('chat.sessionOptionRows.fewerModels', 'Fewer models')
          : t('chat.sessionOptionRows.moreModels', 'More models')
      }
      expanded={expanded}
      accessory={
        <DisclosureChevron expanded={expanded} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
        </DisclosureChevron>
      }
      onPress={onToggle}
    />
  )
}
