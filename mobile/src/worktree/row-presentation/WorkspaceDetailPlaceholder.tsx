import { SquareTerminal } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { EmptyState } from '../../ui/components/EmptyState'
import { View } from '../../ui/primitives'

// Wide tablet/foldable detail stays empty beside list until workspace opens.
export function WorkspaceDetailPlaceholder() {
  const t = useMobileTranslation()
  return (
    <View className="flex-1 bg-background">
      <EmptyState
        icon={SquareTerminal}
        title={t('components.workspaceDetailPlaceholder.title', 'No workspace open')}
        body={t(
          'components.workspaceDetailPlaceholder.description',
          'Pick a workspace from the sidebar to open its terminal here.'
        )}
      />
    </View>
  )
}
