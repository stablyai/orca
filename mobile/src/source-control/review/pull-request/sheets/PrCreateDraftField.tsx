import { Text } from 'react-native'
import { ListRow } from '../../../../components/list/ListGroup'
import { MobileSwitch } from '../../../../components/controls/MobileSwitch'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { prSheetStylesSheet } from '../pr-tab-styles'

export function PrCreateDraftRow({
  draft,
  disabled,
  onChange
}: {
  draft: boolean
  disabled: boolean
  onChange: (draft: boolean) => void
}) {
  const t = useMobileTranslation()
  const label = t('pullRequest.createSheet.draft', 'Create as draft')
  return (
    <ListRow
      title={label}
      accessory={
        <MobileSwitch
          value={draft}
          onValueChange={onChange}
          disabled={disabled}
          accessibilityLabel={label}
        />
      }
    />
  )
}

export function PrCreateDraftWarning({ visible }: { visible: boolean }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(prSheetStylesSheet)
  if (!visible) {
    return null
  }
  return (
    <Text style={styles.note}>
      {t(
        'sourceControl.bitbucketDraftUnavailable',
        'This host cannot create a Bitbucket draft. Update the host, or turn off Create as draft to create a regular PR.'
      )}
    </Text>
  )
}
