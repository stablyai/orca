// One automation's runs from a gap in the chat, newest first and grouped by day, in a sheet that
// scrolls. A run opens its result on a page inside the sheet; runs that didn't finish can be shown alone.
import { Fragment, useRef, useState, type ReactNode } from 'react'
import {
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View
} from 'react-native'
import { ChevronRight, CircleAlert, CircleCheck, Clock } from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  automationResultWords,
  type AutomationResultNote
} from '../../../../../../src/shared/bots/automations/bot-automation-result-note'
import { nativeChatBotUpdateLine } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-update-line'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice-block'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetTopFade } from '../../../../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { MobileSegmentedControl } from '../../../../components/controls/MobileSegmentedControl'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatSheetLinks } from '../message-actions/MobileNativeChatSheetLinks'
import { mobileNativeChatFirstLine } from '../kit/mobile-native-chat-first-line'
import { MobileAutomationResultDetails } from '../MobileNativeChatAutomationResultRow'
import type { MobileBotUpdateGroup } from '../projection/mobile-bot-update-groups'
import { mobileBotAutomationResult } from '../projection/mobile-bot-update-summary'
import { useMobileNativeChatMessageTimeLabel } from './MobileNativeChatMessageTime'

type Run = { row: NativeChatMessage; result: AutomationResultNote | null; at: number }
type Filter = 'all' | 'unfinished'

function startOfDay(at: number): number {
  const date = new Date(at)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function dayLabel(day: number, locale: string, t: Translate): string {
  const now = new Date()
  if (day === startOfDay(now.getTime())) {
    return t('components.native-chat.botRuns.today', 'Today')
  }
  // By the calendar: a day the clocks change isn't 24 hours.
  if (day === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).getTime()) {
    return t('components.native-chat.botRuns.yesterday', 'Yesterday')
  }
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  }).format(day)
}

function byDay(runs: readonly Run[]): { day: number; runs: Run[] }[] {
  const days: { day: number; runs: Run[] }[] = []
  for (const run of runs) {
    const day = startOfDay(run.at)
    const last = days.at(-1)
    if (last?.day === day) {
      last.runs.push(run)
    } else {
      days.push({ day, runs: [run] })
    }
  }
  return days
}

function RunRow({
  run,
  first,
  clock,
  onOpen,
  fontScale
}: {
  run: Run
  first: boolean
  clock: Intl.DateTimeFormat
  onOpen: (run: Run) => void
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const unfinished = run.result?.outcome === 'couldNotFinish'
  const said = run.result
    ? mobileNativeChatFirstLine(automationResultWords(run.result))
    : nativeChatBotUpdateLine(run.row, t).line
  // Without a result nothing says how it ended, only that it ran.
  const Icon = unfinished ? CircleAlert : run.result ? CircleCheck : Clock
  // One shape for every run: when it ran, then what it did, so the list scans down its times.
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => onOpen(run)}
      style={({ pressed }) => [styles.run, pressed && pressedStyle]}
    >
      {first ? null : <View style={styles.separator} />}
      <Icon
        size={20 * fontScale}
        strokeWidth={2}
        color={unfinished ? colors.statusAmber : run.result ? colors.statusGreen : colors.textMuted}
      />
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.time, scaled(type.rowTitle, fontScale)]}>
          {clock.format(run.at)}
        </Text>
        <Text numberOfLines={1} style={[styles.said, scaled(type.rowSubtitle, fontScale)]}>
          {unfinished ? (
            <Text style={styles.unfinished}>
              {t('components.native-chat.botRuns.didNotFinish', 'Didn’t finish')}
            </Text>
          ) : null}
          {unfinished && said ? ' · ' : null}
          {said ||
            (run.result && !unfinished
              ? t('components.native-chat.botRuns.finished', 'Finished')
              : null)}
        </Text>
      </View>
      <ChevronRight size={14 * fontScale} strokeWidth={2} color={colors.textMuted} />
    </Pressable>
  )
}

function scaled(role: { fontSize: number; lineHeight: number }, fontScale: number) {
  return { fontSize: role.fontSize * fontScale, lineHeight: role.lineHeight * fontScale }
}

export function MobileBotRunsSheet({
  group,
  name,
  renderMember,
  onClose,
  fontScale
}: {
  group: MobileBotUpdateGroup
  name: string
  /** A run as the chat draws it, for one that left no result. */
  renderMember: (row: NativeChatMessage) => ReactNode
  onClose: () => void
  fontScale: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const [visible, setVisible] = useState(true)
  const [filter, setFilter] = useState<Filter>('all')
  const [openedId, setOpenedId] = useState<string | null>(null)
  // The list keeps the height it opened at, so the filter never jumps the sheet.
  const [listHeight, setListHeight] = useState(0)
  const list = useRef<ScrollViewInstance>(null)
  const details = useRef<ScrollViewInstance>(null)
  const since = useMobileNativeChatMessageTimeLabel(group.updates[0]?.timestamp, 'since')
  const runs: Run[] = group.updates.toReversed().map((row) => {
    const result = mobileBotAutomationResult(row)
    return { row, result, at: result?.at ?? row.timestamp ?? 0 }
  })
  // From the chat as it is now: a result can be read or cleared while it is open.
  const opened = runs.find((run) => run.row.id === openedId) ?? null
  const openedTime = useMobileNativeChatMessageTimeLabel(opened?.at, false)
  const unfinished = runs.filter((run) => run.result?.outcome === 'couldNotFinish').length
  const shown =
    filter === 'unfinished' ? runs.filter((run) => run.result?.outcome === 'couldNotFinish') : runs
  const clock = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
  const close = () => setVisible(false)
  return (
    <MobileNativeChatSheetLinks onClose={close}>
      <BottomDrawer visible={visible} onClose={close} onAfterClose={onClose}>
        {opened ? (
          <Fragment key="run">
            <SheetHeader
              title={name}
              subtitle={openedTime?.short}
              onBack={{
                label: t('components.native-chat.botRuns.runs', 'Runs'),
                onPress: () => setOpenedId(null)
              }}
              onClose={close}
            />
            <SheetTopFade list={details} />
            <ScrollView
              ref={details}
              style={styles.scroll}
              contentContainerStyle={styles.page}
              showsVerticalScrollIndicator={false}
            >
              {opened.result ? (
                <MobileAutomationResultDetails
                  note={opened.result}
                  cleared={
                    nativeChatNoticeBlock(opened.row.blocks)?.automationResultCleared === true
                  }
                  fontScale={fontScale}
                />
              ) : (
                <View style={styles.member}>{renderMember(opened.row)}</View>
              )}
            </ScrollView>
          </Fragment>
        ) : (
          <>
            <SheetHeader
              title={name}
              subtitle={t('components.native-chat.botRuns.since', '{{count}} runs since {{time}}', {
                count: runs.length,
                time: since?.short ?? ''
              })}
              onClose={close}
            />
            {unfinished > 0 ? (
              <MobileSegmentedControl<Filter>
                segments={[
                  { value: 'all', label: t('components.native-chat.botRuns.all', 'All') },
                  {
                    value: 'unfinished',
                    label: t('components.native-chat.botRuns.didNotFinish', 'Didn’t finish'),
                    trailing: (
                      <Text style={[type.buttonCompact, { color: colors.statusAmberText }]}>
                        {unfinished}
                      </Text>
                    )
                  }
                ]}
                selected={filter}
                onSelect={setFilter}
                onSheet
                fill
                style={styles.filter}
              />
            ) : null}
            <SheetTopFade list={list} />
            <ScrollView
              ref={list}
              style={[styles.scroll, { minHeight: listHeight }]}
              contentContainerStyle={styles.list}
              showsVerticalScrollIndicator={false}
              onLayout={(event) => {
                const height = event.nativeEvent.layout.height
                if (listHeight === 0 && height > 0) {
                  setListHeight(height)
                }
              }}
            >
              {byDay(shown).map(({ day, runs: dayRuns }) => (
                <View key={day}>
                  <View style={styles.day}>
                    <Text style={[styles.dayLabel, type.sectionHeader]}>
                      {dayLabel(day, locale, t)}
                    </Text>
                    <Text style={[styles.dayCount, type.sectionHeader]}>
                      {t('components.native-chat.botRuns.count', '{{count}} runs', {
                        count: dayRuns.length,
                        defaultValue_one: '{{count}} run'
                      })}
                    </Text>
                  </View>
                  <View style={styles.group}>
                    {dayRuns.map((run, index) => (
                      <RunRow
                        key={run.row.id}
                        run={run}
                        first={index === 0}
                        clock={clock}
                        onOpen={(opening) => setOpenedId(opening.row.id)}
                        fontScale={fontScale}
                      />
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
          </>
        )}
      </BottomDrawer>
    </MobileNativeChatSheetLinks>
  )
}

// The drawer already sets the 16 pt edge: groups sit on it, headers and text 16 inside.
const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { maxHeight: 560 },
  filter: { marginTop: spacing.sm },
  list: { paddingBottom: spacing.lg },
  // The row brings the transcript's own 16 pt edge.
  member: { marginHorizontal: -spacing.lg },
  page: { paddingBottom: spacing.lg, gap: spacing.sm },
  day: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingTop: spacing.lgx,
    paddingBottom: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  dayLabel: { color: colors.textSecondary },
  dayCount: { color: colors.textMuted, fontWeight: '400' },
  group: { backgroundColor: colors.sheetGroup, borderRadius: radii.group, overflow: 'hidden' },
  run: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 60,
    paddingVertical: 10,
    paddingHorizontal: spacing.lg
  },
  separator: {
    position: 'absolute',
    top: 0,
    left: spacing.lg + 20 + spacing.md,
    right: spacing.lg,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  words: { flex: 1, minWidth: 0 },
  time: { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
  said: { color: colors.textSecondary },
  unfinished: { color: colors.statusAmberText }
}))
