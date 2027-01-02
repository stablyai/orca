import { View } from 'react-native'
import { Plus } from 'lucide-react-native'
import { ListGroup } from '../../../../components/list/ListGroup'
import { ListRow } from '../../../../components/list/ListRow'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** The running sheet's "New worker" row, below the chat's workers. */
export function MobileNativeChatNewWorkerRow({ onPress }: { onPress: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <View style={{ paddingTop: spacing.md }}>
      <ListGroup>
        <ListRow
          title={t('components.native-chat.workerDock.newWorker', 'New worker')}
          leading={<Plus size={16} color={colors.textPrimary} strokeWidth={2} />}
          onPress={onPress}
        />
      </ListGroup>
    </View>
  )
}
