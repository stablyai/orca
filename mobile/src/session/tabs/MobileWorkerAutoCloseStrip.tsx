import type { MobileSessionGroups } from '../mobile-session-groups'
import { memo, useEffect, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileDictationSpeech } from '../../dictation/use-mobile-dictation-announcements'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { formatWorkerAutoCloseCountdown } from '../../../../src/shared/orchestration/workers/worker-auto-close'
import {
  showsWorkerBadge,
  useMobileWorkerAutoClose,
  workerSubjectOf
} from './mobile-worker-auto-close'

export type MobileWorkerAutoCloseStripController = Pick<
  MobileSessionGroups,
  'connection' | 'tabState'
>

/** Above a temporary orchestration worker's terminal or chat: when it closes, and Keep open. */
export const MobileWorkerAutoCloseStrip = memo(function MobileWorkerAutoCloseStrip({
  controller
}: {
  controller: MobileWorkerAutoCloseStripController
}) {
  const { client, connState } = controller.connection
  const { sessionTabs, activeSessionTabId } = controller.tabState
  const subject = workerSubjectOf(sessionTabs.find((tab) => tab.id === activeSessionTabId))
  const { state, nowMs, keepOpen } = useMobileWorkerAutoClose(client, connState, subject)
  // Only once the countdown runs: while the worker works, the rule it states doesn't matter yet.
  if (!state || state.kept || state.closesAt === null) {
    return null
  }
  // No exit fade: a leaving banner would show Worker beside the header's.
  return (
    <WorkerClosingBanner
      key={JSON.stringify(subject)}
      isWorker={showsWorkerBadge(state)}
      closesAt={state.closesAt}
      nowMs={nowMs}
      onKeepOpen={keepOpen}
    />
  )
})

function WorkerClosingBanner({
  isWorker,
  closesAt,
  nowMs,
  onKeepOpen
}: {
  isWorker: boolean
  closesAt: string
  nowMs: number
  onKeepOpen: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { say, liveText } = useMobileDictationSpeech()
  const closesIn = (now: number) =>
    t('session.workerAutoClose.finished', 'Closes in {{countdown}}', {
      countdown: formatWorkerAutoCloseCountdown(closesAt, now)
    })
  // Said once, when the countdown appears; the ticking text stays out of live regions.
  const [announcement] = useState(() =>
    [
      ...(isWorker ? [t('session.workerAutoClose.badgeTooltip', 'Orchestration worker')] : []),
      closesIn(Date.now())
    ].join(', ')
  )
  useEffect(() => say(announcement), [announcement, say])
  return (
    <View style={styles.band}>
      <View aria-live="polite" pointerEvents="none" style={styles.liveRegion}>
        {liveText.text ? <Text>{liveText.text}</Text> : null}
      </View>
      <View style={styles.info}>
        {isWorker ? (
          // The header's spoken name already says it.
          <View aria-hidden style={styles.badge}>
            <Text style={styles.badgeText}>{t('session.workerAutoClose.badge', 'Worker')}</Text>
          </View>
        ) : null}
        <Text style={styles.message}>{closesIn(nowMs)}</Text>
      </View>
      <Pressable
        style={({ pressed }) => [styles.keepTarget, pressed && pressedStyle]}
        onPress={onKeepOpen}
        accessibilityRole="button"
      >
        <View style={styles.keep}>
          <Text style={styles.keepText}>{t('session.workerAutoClose.keepOpen', 'Keep open')}</Text>
        </View>
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Keep open wraps under the time on narrow widths, long locales and large text.
  band: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.md,
    rowGap: spacing.xs,
    backgroundColor: colors.chatCanvas,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.lg
  },
  liveRegion: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  info: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm,
    rowGap: spacing.xs,
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: '100%'
  },
  badge: {
    maxWidth: '100%',
    borderRadius: radii.pill,
    backgroundColor: colors.textPrimary,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs
  },
  badgeText: { ...type.buttonCompact, color: colors.bgBase },
  message: {
    ...type.footnote,
    flexShrink: 1,
    color: colors.textPrimary,
    fontVariant: ['tabular-nums']
  },
  keepTarget: { maxWidth: '100%', minHeight: 44, justifyContent: 'center' },
  keep: {
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xsm
  },
  keepText: { ...type.buttonCompact, color: colors.textPrimary }
}))
