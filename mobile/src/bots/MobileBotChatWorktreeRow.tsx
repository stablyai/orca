// A chat's workspace line in the Chats tab: the workspace's name and branch, one step under
// its chat, opening the workspace like the desktop's sidebar line does.
import { View } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { ChatWorktreeLine } from './use-chat-worktree-lines'

export function MobileBotChatWorktreeRow({
  line,
  onPress
}: {
  line: ChatWorktreeLine | undefined
  onPress: (() => void) | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const colors = useMobileColors()
  return (
    <View style={styles.nested}>
      <ListRow
        emphasis="content"
        title={line?.name || t('bots.chats.unknownWorkspace', 'Workspace')}
        subtitle={line?.branch ?? undefined}
        leading={<FolderGit2 size={16} color={colors.textMuted} />}
        onPress={onPress}
        disabled={!onPress}
        accessibilityLabel={[line?.name, line?.branch].filter(Boolean).join(', ') || undefined}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // A workspace line sits one step under its chat, as a worker's does.
  nested: { paddingLeft: spacing.xl }
}))
