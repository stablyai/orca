import type { MobileSessionGroups } from '../mobile-session-groups'
import { memo, useEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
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
  'connection' | 'feedback' | 'tabState'
>

// Clears the hidden text once read, so a screen reader can't swipe onto an old time.
const ANNOUNCEMENT_CLEAR_MS = 1500

/** Above a temporary orchestration worker's terminal or chat: when it closes, and Keep open. */
export const MobileWorkerAutoCloseStrip = memo(function MobileWorkerAutoCloseStrip({
  controller
}: {
  controller: MobileWorkerAutoCloseStripController
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const announce = useAccessibilityAnnouncer()
  const { client, connState } = controller.connection
  const { sessionTabs, activeSessionTabId } = controller.tabState
  const subject = workerSubjectOf(sessionTabs.find((tab) => tab.id === activeSessionTabId))
  const { state, nowMs, keepOpen } = useMobileWorkerAutoClose(
    client,
    connState,
    subject,
    controller.feedback.showToast
  )
  // Only once the countdown runs: while the worker works, the rule it states doesn't matter yet.
  const closesAt = state && !state.kept ? state.closesAt : null
  const isWorker = showsWorkerBadge(state)
  const closesIn = (now: number) =>
    t('session.workerAutoClose.finished', 'Closes in {{countdown}}', {
      countdown: formatWorkerAutoCloseCountdown(closesAt ?? '', now)
    })
  const countdownId = closesAt === null ? null : JSON.stringify([subject, closesAt])
  const announcedRef = useRef<string | null>(null)
  const [unspoken, setUnspoken] = useState('')
  // Once per countdown: a failed poll hides the banner and the next brings it back.
  useEffect(() => {
    if (countdownId === null || announcedRef.current === countdownId) {
      return
    }
    announcedRef.current = countdownId
    const time = closesIn(Date.now())
    const message = isWorker
      ? `${t('session.workerAutoClose.badgeTooltip', 'Orchestration worker')}, ${time}`
      : time
    void announce(message).then((spoken) => setUnspoken(spoken ? '' : message))
  })
  useEffect(() => {
    if (!unspoken) {
      return
    }
    const timer = setTimeout(() => setUnspoken(''), ANNOUNCEMENT_CLEAR_MS)
    return () => clearTimeout(timer)
  }, [unspoken])
  return (
    <>
      {/* Always mounted: a live region that arrives with its text may not be read. */}
      <View aria-live="polite" pointerEvents="none" style={styles.liveRegion}>
        {unspoken ? <Text>{unspoken}</Text> : null}
      </View>
      {/* No exit fade: a leaving banner would show Worker beside the header's. */}
      {closesAt !== null && (
        <View style={styles.band}>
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
            onPress={() => {
              // If Keep open fails, the countdown that returns is said again.
              announcedRef.current = null
              keepOpen()
            }}
            accessibilityRole="button"
          >
            <View style={styles.keep}>
              <Text style={styles.keepText}>
                {t('session.workerAutoClose.keepOpen', 'Keep open')}
              </Text>
            </View>
          </Pressable>
        </View>
      )}
    </>
  )
})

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
    minWidth: 0,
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
