import { Text, View } from 'react-native'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-background-task-run'
import { CircleAlert } from 'lucide-react-native'
import { LoadingSpinner } from '../../../../components/feedback/LoadingSpinner'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { BackgroundTaskKindIcon } from '../../input/tasks/MobileNativeChatBackgroundTasks'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT,
  scaledTranscriptGlyphSize
} from './mobile-native-chat-message-styles'
import { MobileNativeChatElapsed } from './MobileNativeChatElapsed'
import {
  mobileNativeChatLooksLikeCommand,
  mobileNativeChatTidyCommand
} from '../tool-results/mobile-native-chat-step-words'
import { EVENT_GLYPH_SIZE } from './MobileNativeChatEventRow'

export function MobileNativeChatBackgroundTaskRun({
  block,
  fontScale
}: {
  block: NativeChatBackgroundTaskBlock
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const row = nativeChatBackgroundTaskRun(block, mobileBackgroundTaskSay(t))
  const meta = chatMetaType(fontScale)
  const working = row.dotState === 'working'
  const failed = row.dotState === 'failed'
  // The task's name, or for want of one its command cut to what it runs, in the code face.
  const command = mobileNativeChatLooksLikeCommand(row.label)
  const label = command ? mobileNativeChatTidyCommand(row.label) : row.label
  // Only a failure says more than its line: the output's last line, where the error usually is.
  const failure = failed ? (row.commandOutputLastLine ?? row.sentence) : null
  const glyphSize = scaledTranscriptGlyphSize(fontScale, EVENT_GLYPH_SIZE)
  return (
    <View testID="background-task-run">
      <View style={styles.header}>
        <View style={styles.glyphSlot}>
          {working ? (
            <LoadingSpinner
              size={scaledTranscriptGlyphSize(fontScale, 14)}
              color={colors.textMuted}
            />
          ) : failed ? (
            <CircleAlert size={glyphSize} color={colors.statusRed} strokeWidth={2} />
          ) : (
            // Faint for every kind, as on desktop: a settled monitor must not look live.
            <BackgroundTaskKindIcon
              kind={row.kind}
              size={EVENT_GLYPH_SIZE}
              color={colors.textMuted}
            />
          )}
        </View>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.label, chatRowType(fontScale), command && styles.command]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.status, meta, failed && styles.failed]}
          numberOfLines={1}
        >
          {failed ? t('chat.eventRow.failedValue', 'failed') : row.status}
          {working && block.startedAt !== undefined ? (
            <>
              {' · '}
              <MobileNativeChatElapsed startedAt={block.startedAt} settledAt={null} counting />
            </>
          ) : null}
        </Text>
      </View>
      {failure ? (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.detail, styles.output, meta, styles.failed]}
          numberOfLines={1}
        >
          {failure}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  header: {
    minHeight: TURN_LINE_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  // The glyph on the transcript's icon column; the title starts on its text column.
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  label: {
    flexShrink: 1,
    color: colors.textPrimary
  },
  command: {
    fontFamily: typography.monoFamily,
    color: colors.textSecondary
  },
  status: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textMuted
  },
  // Under the title, on the transcript's text column.
  detail: {
    color: colors.textMuted,
    paddingLeft: TRANSCRIPT_TEXT_INDENT
  },
  failed: {
    color: colors.statusRed
  },
  output: {
    fontFamily: typography.monoFamily
  }
}))
