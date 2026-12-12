import { Text, View } from 'react-native'
import type { NativeChatBackgroundTaskBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-background-task-run'
import { AgentStateDot } from '../../../../agents/presentation/AgentStateDot'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { BackgroundTaskKindIcon } from '../../input/tasks/MobileNativeChatBackgroundTasks'
import {
  scaledType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT
} from './mobile-native-chat-message-styles'
import { EVENT_GLYPH_SIZE } from './MobileNativeChatEventRow'

// The title reads as an update row; its status and details as the row's times.
const TITLE_SIZE = 17
const DETAIL_SIZE = 15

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
  const meta = scaledType(DETAIL_SIZE, fontScale, 5)
  return (
    <View testID="background-task-run" style={styles.run}>
      <View style={styles.header}>
        {/* Faint for every kind, as on desktop: a settled monitor must not look live. It keeps the icon
            column's size at every text size, as event rows' marks do. */}
        <View style={styles.glyphSlot}>
          <BackgroundTaskKindIcon
            kind={row.kind}
            size={EVENT_GLYPH_SIZE}
            color={colors.textMuted}
          />
        </View>
        <AgentStateDot state={row.dotState} />
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.label, scaledType(TITLE_SIZE, fontScale, 5)]}
          numberOfLines={1}
        >
          {row.label}
        </Text>
        <Text selectable={INLINE_TEXT_SELECTION} style={[styles.status, meta]}>
          {row.status}
        </Text>
      </View>
      {row.sentence === null ? null : (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.detail, meta, row.dotState === 'failed' && styles.failed]}
        >
          {row.sentence}
        </Text>
      )}
      {row.commandOutputLastLine ? (
        // Captured stdout: its last line, where the result or error is; desktop holds the rest.
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.detail, styles.output, meta, row.dotState === 'failed' && styles.failed]}
          numberOfLines={1}
        >
          {row.commandOutputLastLine}
        </Text>
      ) : null}
      {row.output === null ? null : (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.detail, styles.output, meta]}
          numberOfLines={1}
        >
          {row.output}
        </Text>
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  run: {
    paddingVertical: spacing.xs
  },
  header: {
    minHeight: 28,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xsm
  },
  // The glyph on the transcript's icon column; the dot and title start on its text column.
  glyphSlot: {
    width: TRANSCRIPT_GLYPH_SLOT,
    alignItems: 'center',
    marginRight: TRANSCRIPT_TEXT_INDENT - TRANSCRIPT_GLYPH_SLOT - spacing.xsm
  },
  label: {
    flexShrink: 1,
    color: colors.textPrimary
  },
  status: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textMuted
  },
  // Under the dot, on the transcript's text column.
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
