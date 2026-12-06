import { ICON_STROKE } from '../../ui/icon'
import { PencilLine } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'

// Under a row's real name: a rename the desktop hasn't taken yet.
export function WorktreeUnsavedName({ name }: { name: string }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <View className="mt-0.5 flex-row items-center gap-1">
      <PencilLine strokeWidth={ICON_STROKE} size={16} color={colors.mutedForeground} />
      <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
        {t('components.worktreeListRow.unsavedName', 'Unsaved name: {{name}}', { name })}
      </Text>
    </View>
  )
}
