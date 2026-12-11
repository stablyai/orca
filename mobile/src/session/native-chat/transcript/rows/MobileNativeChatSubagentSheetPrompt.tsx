import { useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { MobileNativeChatMarkdown } from '../message-content/MobileNativeChatMarkdown'
import { MobileNativeChatUserMessageFold } from '../message-content/MobileNativeChatUserMessageFold'
import { useNativeChatProseText } from '../../preferences/native-chat-text-settings'

// As desktop's subagent prompt card: the task the main agent gave, in the user bubble, folded to 3 lines.
const PROMPT_FOLD_LINES = 3

/** The open subagent's task, drawn as the oldest row of its transcript. */
export function MobileNativeChatSubagentSheetPrompt({
  prompt,
  fontScale
}: {
  prompt: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(fontScale, true)
  const [open, setOpen] = useState(false)
  return (
    <View style={styles.card} testID="subagent-sheet-prompt">
      <Text style={styles.heading} accessibilityRole="header">
        {t('chat.subagentGroup.prompt', 'Prompt')}
      </Text>
      <MobileNativeChatUserMessageFold
        text={prompt}
        fontScale={fontScale}
        open={open}
        onToggle={() => setOpen((value) => !value)}
        foldLines={PROMPT_FOLD_LINES}
      >
        <MobileNativeChatMarkdown content={prompt} tone="userMessage" {...prose} />
      </MobileNativeChatUserMessageFold>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    marginBottom: spacing.sm,
    gap: spacing.xs,
    backgroundColor: colors.chatUserSurface,
    borderWidth: 1,
    borderColor: colors.chatUserBorder,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm
  },
  heading: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  }
}))
