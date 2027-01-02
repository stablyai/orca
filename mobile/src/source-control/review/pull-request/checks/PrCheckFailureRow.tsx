import { useRef, useState } from 'react'
import { Pressable, Text, View, type HostInstance } from 'react-native'
import {
  Copy,
  CircleX,
  ExternalLink,
  MoreHorizontal,
  Sparkles,
  SquareTerminal
} from 'lucide-react-native'
import { pressedStyle, radii, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { LIST_LEADING_SLOT, LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { PullDownMenu } from '../../../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { PRCheckDetailView, type DetailEntry } from './PRCheckDetail'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileStateButton } from '../../../../components/feedback/MobileStateView'
import { PR_TOUCH_TARGET } from '../comments/PrThreadRow'
import { presentCheckDetail, presentFailureAnnotation } from './pr-check-detail-content'
import { WaitSpinner } from '../../../../components/feedback/WaitSpinner'

// A failing check shows its error under its name and offers the two actions that settle it; the rest sit in ⋯.
export function PrCheckFailureRow({
  provider = 'github',
  check,
  entry,
  initiallyOpen,
  onOpen,
  actionable,
  fixLabel,
  onFix,
  fixBusy,
  fixAvailable,
  fixShown
}: {
  provider?: 'github' | 'gitlab'
  check: PRCheckDetail
  entry: DetailEntry | undefined
  initiallyOpen: boolean
  onOpen: () => void
  actionable: boolean
  fixLabel: string
  onFix: () => void
  fixBusy: boolean
  fixAvailable: boolean
  /** False when the host is too old to start agents; the list says so once at its end. */
  fixShown: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [open, setOpen] = useState(initiallyOpen)
  const [showLog, setShowLog] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const menuRef = useRef<HostInstance>(null)
  const details = entry?.status === 'loaded' ? entry.details : null
  const content = details ? presentCheckDetail(details, t) : null
  const annotation =
    (details && presentFailureAnnotation(details.annotations, t)) ?? content?.annotations[0]
  const step = content?.jobs[0]?.failedSteps[0] ?? null
  const fallbackLine = step?.name ?? content?.summaryLines[1] ?? null
  const isCancelled = check.conclusion === 'cancelled'
  const errorText = annotation
    ? [annotation.locator, annotation.title, annotation.message].filter(Boolean).join('\n')
    : fallbackLine
  const duration = details ? checkDuration(details.startedAt, details.completedAt, t) : null
  const menuGroups: ActionSheetAction[][] = [
    [
      {
        label:
          open && showLog
            ? t('pullRequest.screens.hideLog', 'Hide log')
            : t('pullRequest.screens.viewLog', 'View log'),
        icon: SquareTerminal,
        onPress: () => {
          if (open && showLog) {
            setShowLog(false)
            return
          }
          onOpen()
          setOpen(true)
          setShowLog(true)
        }
      },
      ...(errorText
        ? [
            {
              label: t('pullRequest.screens.copyError', 'Copy error'),
              icon: Copy,
              onPress: () => {
                setCopyFailed(false)
                // Copy is silent; only a failure buzzes.
                void clipboard.writeText(errorText).then(undefined, () => {
                  triggerError()
                  setOpen(true)
                  setCopyFailed(true)
                })
              }
            }
          ]
        : []),
      ...(check.url
        ? [
            {
              label:
                provider === 'gitlab'
                  ? t('pullRequest.menu.openOnGitLab', 'Open on GitLab')
                  : t('pullRequest.screens.openOnGitHub', 'Open on GitHub'),
              icon: ExternalLink,
              onPress: () => check.url && openExternalLink(check.url)
            }
          ]
        : [])
    ]
  ]
  return (
    <View style={styles.row}>
      <View style={styles.head}>
        <Pressable
          style={({ pressed }) => [styles.headMain, pressed && pressedStyle]}
          onPress={() => {
            if (!open) {
              onOpen()
            }
            setOpen((value) => !value)
          }}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          accessibilityLabel={check.name}
        >
          <View style={styles.leading}>
            <CircleX
              size={20}
              color={isCancelled ? colors.textSecondary : colors.statusRed}
              strokeWidth={2}
            />
          </View>
          <View style={styles.titles}>
            <Text style={styles.title} numberOfLines={1}>
              {check.name}
            </Text>
            <Text style={styles.subtitle} numberOfLines={1}>
              {isCancelled
                ? t('pullRequest.checkStatus.cancelled', 'Cancelled')
                : duration
                  ? t('pullRequest.screens.failedAfter', 'Failed after {{duration}}', { duration })
                  : t('pullRequest.screens.failed', 'Failed')}
            </Text>
          </View>
        </Pressable>
        <Pressable
          ref={menuRef}
          onPress={() => setMenuOpen(true)}
          style={({ pressed }) => [styles.more, pressed && pressedStyle]}
          accessibilityRole="button"
          accessibilityLabel={t('pullRequest.screens.checkActions', 'More for {{name}}', {
            name: check.name
          })}
        >
          <MoreHorizontal size={MORE_ICON} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      </View>
      <AutoHeight open={open}>
        <View style={styles.body}>
          {!entry || entry.status === 'loading' ? (
            <WaitSpinner style={styles.loading} />
          ) : entry.status === 'error' ? (
            <View style={styles.loadError}>
              <Text style={[styles.muted, styles.loadErrorText]}>{entry.message}</Text>
              <MobileStateButton inRow label={t('common.retry', 'Retry')} onPress={onOpen} />
            </View>
          ) : annotation ? (
            <View style={[styles.error, isCancelled && styles.cancelledDetail]}>
              <Text style={styles.codeMuted} numberOfLines={1}>
                {annotation.locator}
              </Text>
              {annotation.title ? <Text style={styles.codeText}>{annotation.title}</Text> : null}
              <Text
                style={
                  isCancelled && annotation.level !== 'failure'
                    ? styles.codeMuted
                    : styles.codeError
                }
                numberOfLines={6}
              >
                {annotation.message}
              </Text>
            </View>
          ) : fallbackLine ? (
            <View style={[styles.error, isCancelled && styles.cancelledDetail]}>
              <Text
                style={
                  isCancelled && step && step.state !== 'cancelled'
                    ? styles.codeError
                    : styles.codeText
                }
              >
                {fallbackLine}
              </Text>
            </View>
          ) : null}
          {actionable && fixShown ? (
            <MobilePendingButton
              label={fixLabel}
              icon={<Sparkles size={17} color={colors.bgBase} strokeWidth={2.2} />}
              style={styles.fix}
              labelStyle={styles.fixLabel}
              spinnerColor={colors.bgBase}
              pending={fixBusy}
              disabled={!fixAvailable}
              onPress={onFix}
            />
          ) : null}
          {copyFailed ? (
            <Text style={styles.copyFailed}>
              {t('pullRequest.screens.copyErrorFailed', 'Could not copy the error.')}
            </Text>
          ) : null}
          {showLog && entry?.status === 'loaded' ? <PRCheckDetailView entry={entry} /> : null}
        </View>
      </AutoHeight>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  )
}

function checkDuration(
  startedAt: string | null,
  completedAt: string | null,
  t: Translate
): string | null {
  const start = startedAt ? Date.parse(startedAt) : Number.NaN
  const end = completedAt ? Date.parse(completedAt) : Number.NaN
  const seconds = Math.round((end - start) / 1000)
  if (!Number.isFinite(seconds) || seconds < 0) {
    return null
  }
  if (seconds < 60) {
    return t('pullRequest.screens.durationSeconds', '{{seconds}}s', { seconds })
  }
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) {
    return t('pullRequest.screens.durationMinutes', '{{minutes}}m {{seconds}}s', {
      minutes,
      seconds: seconds % 60
    })
  }
  return t('pullRequest.screens.durationHours', '{{hours}}h {{minutes}}m', {
    hours: Math.floor(minutes / 60),
    minutes: minutes % 60
  })
}

const INDENT = LIST_LEADING_SLOT + spacing.md
const MORE_ICON = 18
const TITLES_GAP = 2
const TITLES_HEIGHT = type.rowTitle.lineHeight + TITLES_GAP + type.rowSubtitle.lineHeight

const stylesSheet = themedStyleSheet((colors) => ({
  row: { paddingHorizontal: LIST_ROW_PADDING, paddingVertical: spacing.md },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  headMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  leading: { width: LIST_LEADING_SLOT, alignItems: 'center' },
  titles: { flex: 1, gap: TITLES_GAP },
  title: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary },
  subtitle: { ...type.rowSubtitle, color: colors.textSecondary },
  // A real 44 pt box whose glyph sits on the row's content edge, without growing the row.
  more: {
    width: PR_TOUCH_TARGET,
    height: PR_TOUCH_TARGET,
    marginVertical: -(PR_TOUCH_TARGET - TITLES_HEIGHT) / 2,
    marginRight: -(PR_TOUCH_TARGET - MORE_ICON) / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  body: { marginLeft: INDENT, paddingTop: spacing.sm, gap: spacing.md },
  loading: { alignSelf: 'flex-start' },
  loadError: { alignItems: 'flex-start', gap: spacing.sm },
  // Else a long URL widens the text past the row.
  loadErrorText: { alignSelf: 'stretch' },
  muted: { ...type.body, color: colors.textSecondary },
  // The failure's one fix, as tall as every tap target, sized to its words.
  fix: {
    alignSelf: 'flex-start',
    height: PR_TOUCH_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.control,
    backgroundColor: colors.surfaceBright
  },
  fixLabel: { ...type.button, color: colors.bgBase },
  error: {
    borderLeftWidth: 2,
    borderLeftColor: colors.statusRed,
    paddingLeft: spacing.md,
    paddingVertical: 2,
    gap: 2
  },
  cancelledDetail: { borderLeftColor: colors.textSecondary },
  codeMuted: { ...type.codeDense, color: colors.textMuted },
  codeText: { ...type.codeDense, color: colors.textPrimary },
  codeError: { ...type.codeDense, color: colors.statusRed },
  copyFailed: { ...type.footnote, color: colors.statusRed }
}))
