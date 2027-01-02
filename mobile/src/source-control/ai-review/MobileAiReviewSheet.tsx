import { useEffect, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import type { AiReviewRange, AiReviewSeverity } from '#shared/ai-review/ai-review-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { SheetSecondaryButton } from '../../components/sheets/SheetSecondaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing, typography } from '../../theme/mobile-theme'
import { useMobileAiReview } from './use-mobile-ai-review'
import {
  mobileAiReviewerStateLabel,
  mobileAiReviewRangeLabel,
  mobileAiReviewReviewersLabel,
  mobileAiReviewSeverityLabel
} from './mobile-ai-review-copy'

const FALLBACK_DEFAULTS = ['claude', 'codex']

export function MobileAiReviewSheet({
  visible,
  onClose,
  client,
  worktreeId,
  branchBaseRef
}: {
  visible: boolean
  onClose: () => void
  client: RpcClient | null
  worktreeId: string
  /** The branch compare base; branch review is offered only when there is one. */
  branchBaseRef: string | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const review = useMobileAiReview(client, worktreeId, visible)
  const [picked, setPicked] = useState<string[] | null>(null)
  const [rangeKind, setRangeKind] = useState<'uncommitted' | 'branch'>('uncommitted')
  const { load, reviewers, run } = review
  useEffect(() => {
    if (visible) {
      load()
    }
  }, [load, visible])
  useEffect(() => {
    if (reviewers && picked === null) {
      const available = reviewers.filter((r) => r.available).map((r) => r.id)
      const defaults = FALLBACK_DEFAULTS.filter((id) => available.includes(id))
      setPicked(defaults.length ? defaults : available.slice(0, 1))
    }
  }, [picked, reviewers])
  const running = run?.state === 'running'
  // A reviewer that became unavailable (e.g. uninstalled) leaves the selection.
  const selection = (picked ?? []).filter((id) =>
    reviewers?.some((reviewer) => reviewer.id === id && reviewer.available)
  )
  const range: AiReviewRange =
    rangeKind === 'branch' && branchBaseRef
      ? { kind: 'branch', baseRef: branchBaseRef }
      : { kind: 'uncommitted' }
  const severityColor = (severity: AiReviewSeverity): string =>
    severity === 'blocker'
      ? colors.statusRed
      : severity === 'should-fix'
        ? colors.statusAmber
        : colors.textMuted

  return (
    <BottomDrawer visible={visible} onClose={onClose} contentScrollable>
      <ScrollView contentContainerStyle={styles.content} testID="ai-review-sheet">
        <Text style={styles.title}>{t('sourceControl.aiReview.title', 'Review with AI')}</Text>
        {running ? (
          // The running review's own range, which another device may have chosen; the pick waits for the next one.
          <Text style={styles.muted}>{mobileAiReviewRangeLabel(run.range, t)}</Text>
        ) : branchBaseRef ? (
          <MobileSegmentedControl
            onSheet
            fill
            selected={rangeKind}
            onSelect={setRangeKind}
            segments={[
              {
                value: 'uncommitted',
                label: t('sourceControl.aiReview.uncommitted', 'Uncommitted')
              },
              {
                value: 'branch',
                label: t('sourceControl.aiReview.branch', 'Branch vs {{baseRef}}', {
                  baseRef: branchBaseRef
                })
              }
            ]}
          />
        ) : null}
        <Text style={styles.section}>{t('sourceControl.aiReview.reviewers', 'Reviewers')}</Text>
        {(reviewers ?? []).map((reviewer) => (
          <View key={reviewer.id} style={styles.row}>
            <View style={styles.rowText}>
              <Text style={styles.rowLabel}>{reviewer.label}</Text>
              {reviewer.unavailableReason ? (
                <Text style={styles.muted}>{reviewer.unavailableReason}</Text>
              ) : null}
            </View>
            <MobileSwitch
              value={selection.includes(reviewer.id)}
              disabled={!reviewer.available || running}
              accessibilityLabel={reviewer.label}
              onValueChange={(on) =>
                setPicked((current) =>
                  on
                    ? [...(current ?? []), reviewer.id]
                    : (current ?? []).filter((id) => id !== reviewer.id)
                )
              }
            />
          </View>
        ))}
        {run ? (
          <>
            <Text style={styles.section}>
              {run.state === 'interrupted'
                ? t('sourceControl.aiReview.interrupted', 'Review interrupted')
                : t('sourceControl.aiReview.status', 'Status')}
            </Text>
            {run.reviewers.map((reviewer) => (
              <View key={reviewer.reviewerId} style={styles.statusRow}>
                <Text style={styles.rowLabel}>{reviewer.label}</Text>
                <Text style={styles.muted}>
                  {reviewer.state === 'done'
                    ? t('sourceControl.aiReview.findingCount', 'Findings: {{total}}', {
                        total: reviewer.findingCount ?? 0
                      })
                    : mobileAiReviewerStateLabel(reviewer.state, t)}
                </Text>
                {reviewer.error ? <Text style={styles.error}>{reviewer.error}</Text> : null}
              </View>
            ))}
          </>
        ) : null}
        {review.findings.length > 0 ? (
          <>
            <Text style={styles.section}>{t('sourceControl.aiReview.findings', 'Findings')}</Text>
            {review.findings.map((finding) => (
              <View key={finding.id} style={styles.finding} testID="ai-review-finding">
                <Text
                  style={[
                    styles.findingMeta,
                    { color: severityColor(finding.aiReview?.severity ?? 'note') }
                  ]}
                >
                  {`${mobileAiReviewSeverityLabel(finding.aiReview?.severity ?? 'note', t)} · ${mobileAiReviewReviewersLabel(finding.aiReview, t)}`}
                </Text>
                <Text style={styles.rowLabel}>{finding.aiReview?.title ?? finding.body}</Text>
                <Text style={styles.muted} numberOfLines={1}>
                  {finding.lineNumber > 0
                    ? `${finding.filePath}:${finding.lineNumber}`
                    : finding.filePath}
                </Text>
              </View>
            ))}
          </>
        ) : null}
        {review.error ? <Text style={styles.error}>{review.error}</Text> : null}
        <View style={styles.buttons}>
          {running ? (
            <SheetSecondaryButton
              label={t('sourceControl.aiReview.stop', 'Stop review')}
              onPress={review.cancel}
            />
          ) : (
            <SheetPrimaryButton
              label={
                run
                  ? t('sourceControl.aiReview.runAgain', 'Run again')
                  : t('sourceControl.aiReview.run', 'Run review')
              }
              busy={review.starting}
              disabled={selection.length === 0 || review.starting}
              onPress={() => review.start(selection, range)}
              testID="ai-review-run"
            />
          )}
        </View>
      </ScrollView>
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.sm, paddingBottom: spacing.lg },
  title: { fontSize: 16, fontWeight: '700', color: colors.textPrimary },
  section: {
    marginTop: spacing.sm,
    fontSize: typography.metaSize,
    fontWeight: '600',
    color: colors.textSecondary
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  rowText: { flex: 1 },
  rowLabel: { fontSize: typography.bodySize, color: colors.textPrimary },
  muted: { fontSize: typography.metaSize, color: colors.textMuted },
  error: { fontSize: typography.metaSize, color: colors.statusRed },
  statusRow: { gap: spacing.xxs },
  finding: { gap: spacing.xxs, paddingVertical: spacing.xs },
  findingMeta: { fontSize: typography.metaSize, fontWeight: '600' },
  buttons: { marginTop: spacing.md }
}))
