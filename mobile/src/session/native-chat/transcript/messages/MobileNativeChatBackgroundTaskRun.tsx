import { useRef, useState } from 'react'
import {
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View
} from 'react-native'
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { nativeChatBackgroundTaskRun } from '#shared/native-chat/transcript/turns/native-chat-background-task-run'
import { ChevronRight, CircleAlert } from 'lucide-react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { pressedStyle, radii, spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { BackgroundTaskKindIcon } from '../../input/tasks/BackgroundTaskKindIcon'
import { useMobileNativeChatOpenLiveSheet } from '../../input/live-rail/mobile-native-chat-live-sheet-context'
import {
  chatMetaType,
  chatRowType,
  TRANSCRIPT_GLYPH_SLOT,
  TRANSCRIPT_TEXT_INDENT,
  TURN_LINE_HEIGHT,
  scaledTranscriptGlyphSize
} from './mobile-native-chat-message-styles'
import {
  nativeChatLooksLikeCommand,
  nativeChatTidyCommand
} from '#shared/native-chat/tools/native-chat-tidy-command'
import { mobileNativeChatStepExitCode } from '../tool-results/mobile-native-chat-step-words'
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
  const [sheet, setSheet] = useState<'closed' | 'open' | 'closing'>('closed')
  const list = useRef<ScrollViewInstance>(null)
  const row = nativeChatBackgroundTaskRun(block, mobileBackgroundTaskSay(t))
  const meta = chatMetaType(fontScale)
  const working = row.dotState === 'working'
  const failed = row.dotState === 'failed'
  // The task's name, or for want of one its command cut to what it runs, in the code face.
  const command = nativeChatLooksLikeCommand(row.label)
  const label = command ? nativeChatTidyCommand(row.label) : row.label
  const fullCommand = command && row.label.trim() !== label.trim() ? row.label : null
  const badExit = working ? undefined : mobileNativeChatStepExitCode(row.exitCode)
  // Only a failure says more than its line inline; any outcome, output, or path opens in its sheet.
  // A sentence that only says how the command exited would repeat the exit code beside the name.
  const failure =
    failed && badExit === undefined ? (row.commandOutputLastLine ?? row.sentence) : null
  const hasDetail =
    row.sentence !== null ||
    row.commandOutput !== null ||
    row.output !== null ||
    fullCommand !== null
  const glyphSize = scaledTranscriptGlyphSize(fontScale, EVENT_GLYPH_SIZE)
  // Still running: it lives in the rail above the composer, and its row opens the rail's sheet.
  const openLive = useMobileNativeChatOpenLiveSheet()
  const opensLive = working && openLive !== null
  const opens = opensLive || hasDetail
  const sheetSubtitle = row.status
    ? row.status.charAt(0).toLocaleUpperCase() + row.status.slice(1)
    : undefined
  return (
    <View testID="background-task-run">
      <Pressable
        style={({ pressed }) => [styles.header, opens && pressed && pressedStyle]}
        onPress={opensLive ? openLive : hasDetail ? () => setSheet('open') : undefined}
        disabled={!opens}
        accessibilityRole={opens ? 'button' : undefined}
        accessibilityHint={
          opens ? t('chat.nativeChatToolLine.opensDetails', 'Opens its details') : undefined
        }
      >
        <View style={styles.glyphSlot}>
          {failed ? (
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
          selectable={!opens && INLINE_TEXT_SELECTION}
          style={[styles.label, chatRowType(fontScale), command && styles.command]}
          numberOfLines={1}
        >
          {label}
        </Text>
        <View style={styles.trailing}>
          <Text
            selectable={!opens && INLINE_TEXT_SELECTION}
            style={[styles.status, meta, (failed || badExit !== undefined) && styles.failed]}
            numberOfLines={1}
          >
            {badExit !== undefined
              ? t('chat.toolSheet.exitCode', 'exit {{value0}}', { value0: badExit })
              : failed
                ? t('chat.eventRow.failedValue', 'failed')
                : row.status}
          </Text>
          {opens ? (
            <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
          ) : null}
        </View>
      </Pressable>
      {failure ? (
        <Text
          selectable={INLINE_TEXT_SELECTION}
          style={[styles.detail, styles.output, meta, styles.failed]}
          numberOfLines={1}
        >
          {failure}
        </Text>
      ) : null}
      {hasDetail && sheet !== 'closed' ? (
        <BottomDrawer
          visible={sheet === 'open'}
          onClose={() => setSheet('closing')}
          onAfterClose={() => setSheet((current) => (current === 'closing' ? 'closed' : current))}
        >
          <SheetHeader title={label} subtitle={sheetSubtitle} onClose={() => setSheet('closing')} />
          <ScrollView
            ref={list}
            style={styles.sheetScroll}
            contentContainerStyle={styles.sheetBody}
          >
            {fullCommand ? (
              <>
                <Text style={[styles.sheetSection, chatRowType(fontScale)]}>
                  {t('chat.toolSheet.command', 'Command')}
                </Text>
                <View style={styles.codeBox}>
                  <Text selectable style={[styles.codeText, meta]}>
                    {fullCommand}
                  </Text>
                </View>
              </>
            ) : null}
            {row.sentence ? (
              <Text selectable style={[styles.sheetText, failed && styles.failed]}>
                {row.sentence}
              </Text>
            ) : null}
            {row.commandOutput ? (
              <>
                <Text style={[styles.sheetSection, chatRowType(fontScale)]}>
                  {t('chat.toolSheet.output', 'Output')}
                </Text>
                <View style={styles.codeBox}>
                  <Text selectable style={[styles.codeText, meta, failed && styles.failed]}>
                    {row.commandOutput}
                  </Text>
                </View>
              </>
            ) : null}
            {row.output ? (
              <Text selectable style={[styles.outputPath, meta]}>
                {row.output}
              </Text>
            ) : null}
            <View style={styles.sheetEnd} />
          </ScrollView>
        </BottomDrawer>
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
  // A step like any other: the agent's words are the only black text in a turn.
  label: {
    flexShrink: 1,
    color: colors.textSecondary
  },
  command: {
    fontFamily: typography.monoFamily,
    color: colors.textSecondary
  },
  trailing: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
    paddingLeft: spacing.sm
  },
  status: {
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
  },
  sheetScroll: {
    maxHeight: 480
  },
  sheetBody: {
    paddingHorizontal: spacing.lg,
    gap: spacing.sm
  },
  sheetSection: {
    color: colors.textMuted,
    marginTop: spacing.xs
  },
  sheetText: {
    ...type.body,
    color: colors.textPrimary
  },
  codeBox: {
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.chatPanel,
    padding: spacing.sm
  },
  codeText: {
    color: colors.textPrimary,
    fontFamily: typography.monoFamily
  },
  outputPath: {
    color: colors.textMuted,
    fontFamily: typography.monoFamily
  },
  sheetEnd: {
    height: spacing.lg
  }
}))
