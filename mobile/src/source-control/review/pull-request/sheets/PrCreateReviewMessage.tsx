import { Text, View } from 'react-native'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { prSheetStylesSheet } from '../pr-tab-styles'

export type PrCreateReviewMessageState = { text: string; error: boolean; inspectUrl?: string }

export function PrCreateReviewMessage({ message }: { message: PrCreateReviewMessageState }) {
  const styles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const inspectUrl = message.inspectUrl
  return (
    <View>
      <Text style={message.error ? styles.error : styles.note}>{message.text}</Text>
      {inspectUrl ? (
        <ListGroup>
          <ListRow
            title={t('sourceControl.inspectMatchingDraft', 'Inspect matching draft')}
            onPress={() => void openExternalLink(inspectUrl)}
          />
        </ListGroup>
      ) : null}
    </View>
  )
}
