import { useEffect, useMemo, useState } from 'react'
import { ScrollView, Text, View } from 'react-native'
import {
  ArrowUpRight,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  LoaderCircle,
  RotateCw
} from 'lucide-react-native'
import { NavBarButton } from '../../../../components/nav-bar/NavBarButton'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import {
  MobileLoadErrorState,
  MobileStateView
} from '../../../../components/feedback/MobileStateView'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import { isCompletePRCheckOwner } from '#shared/github/checks/complete-pr-check-owner'
import { getPRCheckRerunHeadSha } from '#shared/github/checks/pr-check-head'
import type { PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PRCheckDetail } from '#shared/github/checks/check-types'
import { isBrokenCheck } from '#shared/source-control/checks/pr-checks-fix-prompt'
import { sortChecksBySeverity } from '#shared/source-control/checks/pr-check-severity-order'
import { buildPrFixChecksPrompt } from '../../agent-launch/pr-ai-triage-prompt'
import { AutoHeight } from '../../../../components/motion/AutoHeight'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import {
  ListGroup,
  ListRow,
  SectionHeader,
  LIST_LEADING_INSET
} from '../../../../components/list/ListGroup'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import {
  checkNeedsAction,
  checkOutcome,
  checksNeedActionLabel,
  prCheckKey
} from './pr-checks-presentation'
import { NotReady, ScreenFrame, type ScreenProps } from '../pr-tab-screen-frame'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { readyPrData } from '../use-mobile-pr-tab'
import { formatReviewNumber } from '../mobile-gitlab-mr-adapter'
import { PrCheckFailureRow } from './PrCheckFailureRow'

const PREFETCHED_FAILURES = 3

export function PrChecksScreen({ tab, onBack, bottomInset = 0 }: ScreenProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const data = readyPrData(tab)
  const { checkDetails: cache, ensureCheckDetail: ensure } = tab
  const checks = useMemo(() => sortChecksBySeverity(data?.checks ?? []), [data?.checks])
  const failing = useMemo(
    () => checks.filter((check) => checkOutcome(check) === 'failure'),
    [checks]
  )
  const cancelled = checks.filter((check) => checkOutcome(check) === 'cancelled')
  const { hostCapabilities } = useHostProtocolGates()
  // A host too old to start agents gets no Fix buttons (nor their agent lookup); one quiet line at the end says why.
  const canFix = tab.triage.availability !== 'update-required'
  const fixAgent = useMobileLaunchAgentLabel({
    client: tab.client,
    worktreeId: tab.worktreeId,
    hostCapabilities,
    actionId: 'fixChecks',
    enabled: canFix && failing.length + cancelled.length > 0
  })
  const fixLabel = fixAgent
    ? t('pullRequest.screens.fixWith', 'Fix with {{agent}}', { agent: fixAgent })
    : t('pullRequest.screens.fixWithAi', 'Fix with AI')
  const waiting = checks.filter(checkNeedsAction)
  const running = checks.filter(
    (check) => !checkNeedsAction(check) && checkOutcome(check) === 'pending'
  )
  const passed = checks.filter((check) => checkOutcome(check) === 'success')
  const other = checks.filter((check) => checkOutcome(check) === 'neutral')
  const [showPassed, setShowPassed] = useState(false)

  // One bounded identity set owns both initial expansion and its detail reads across sections.
  const initialDetails = useMemo(
    () =>
      new Map(
        checks
          .filter((check) => ['failure', 'cancelled'].includes(checkOutcome(check)))
          .slice(0, PREFETCHED_FAILURES)
          .map((check) => [prCheckKey(check), check])
      ),
    [checks]
  )
  useEffect(() => {
    initialDetails.forEach((check) => ensure(check))
  }, [ensure, initialDetails])

  const fixChecks = (target: PRCheckDetail[]) => {
    if (data) {
      const { client, worktreeId } = tab
      void tab.triage.launch('fix-checks', () =>
        buildPrFixChecksPrompt({
          client,
          worktreeId,
          provider: data.provider ?? 'github',
          gitlabProject: data.gitlabProject ?? null,
          pr: data.pr,
          checks: target
        })
      )
    }
  }
  const notice = tab.triage.noticeFor('fix-checks')
  const isGitLab = data?.provider === 'gitlab'
  // The host reruns every failed check at once, so that is one action for the screen, not one per row.
  const rerunnable = isGitLab
    ? [...failing, ...cancelled].some(
        (check) => isBrokenCheck(check) && typeof check.gitlabJobId === 'number'
      )
    : [...failing, ...cancelled].some(isBrokenCheck)

  return (
    <ScreenFrame
      title={t('pullRequest.checksSection.title', 'Checks')}
      subtitle={data ? formatReviewNumber(data.provider ?? 'github', data.pr.number) : undefined}
      onBack={onBack}
      provider={tab.provider}
      create={
        data && rerunnable ? (
          <NavBarButton
            icon={RotateCw}
            onPress={() =>
              tab.actions.rerunFailingChecks({
                headSha: data.pr.headSha,
                expectedHeadSha: getPRCheckRerunHeadSha(checks, data.pr.headSha)
              })
            }
            disabled={tab.actions.isBusy({ kind: 'rerun' })}
            accessibilityLabel={t('pullRequest.screens.rerunFailed', 'Rerun failed checks')}
          />
        ) : undefined
      }
    >
      {!data ? (
        <NotReady tab={tab} />
      ) : data.checksError ? (
        <ChecksLoadError tab={tab} error={data.checksError} bottomInset={bottomInset} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: bottomInset + spacing.lg }}>
          <ChecksSummary
            failing={failing.length}
            cancelled={cancelled.length}
            waiting={waiting.length}
            running={running.length}
            passed={passed.length}
            live={tab.polling}
            t={t}
          />
          {data.checks.length === 0 ? <EmptyChecks pr={data.pr} t={t} /> : null}
          {[
            { label: t('pullRequest.screens.failing', 'Failing'), checks: failing },
            { label: t('pullRequest.checkStatus.cancelled', 'Cancelled'), checks: cancelled }
          ]
            .filter((section) => section.checks.length > 0)
            .map((section) => (
              <View key={section.label}>
                <SectionHeader title={section.label} />
                <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                  {section.checks.map((check) => (
                    <PrCheckFailureRow
                      key={prCheckKey(check)}
                      provider={data.provider ?? 'github'}
                      initiallyOpen={initialDetails.has(prCheckKey(check))}
                      // Expanding a row or viewing its log is the user's act; auto-prefetch above stays passive.
                      onOpen={() => ensure(check, { wakeWslDistro: true })}
                      check={check}
                      entry={cache[prCheckKey(check)]}
                      actionable={isBrokenCheck(check)}
                      fixLabel={fixLabel}
                      onFix={() => fixChecks([check])}
                      fixBusy={tab.triage.isBusy('fix-checks')}
                      fixAvailable={tab.triage.availability === 'available'}
                      fixShown={canFix}
                    />
                  ))}
                </ListGroup>
              </View>
            ))}
          {(failing.length + cancelled.length > 0 && canFix) || tab.actions.error ? (
            <View style={styles.notes}>
              {failing.length + cancelled.length > 0 && canFix ? (
                <AgentLaunchNotice
                  availability={tab.triage.availability}
                  success={notice.success}
                  error={notice.error}
                  hostUpdate={notice.hostUpdate}
                  warning={notice.warning}
                  undeliveredPrompt={notice.undeliveredPrompt}
                  opens={notice.opens}
                  errorStyle={styles.error}
                />
              ) : null}
              {tab.actions.error ? <Text style={styles.error}>{tab.actions.error}</Text> : null}
            </View>
          ) : null}
          {waiting.length > 0 ? (
            <View>
              <SectionHeader
                title={t('pullRequest.checkStatus.actionRequired', 'Action required')}
              />
              <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                {waiting.map((check) => (
                  <CheckRow key={prCheckKey(check)} check={check} tone="waiting" />
                ))}
              </ListGroup>
            </View>
          ) : null}
          {running.length > 0 ? (
            <View>
              <SectionHeader title={t('pullRequest.screens.runningSection', 'Running')} />
              <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                {running.map((check) => (
                  <CheckRow
                    key={prCheckKey(check)}
                    check={check}
                    tone="running"
                    subtitle={
                      check.status === 'queued'
                        ? t('pullRequest.screens.queued', 'Queued')
                        : t('pullRequest.screens.inProgress', 'In progress')
                    }
                  />
                ))}
              </ListGroup>
            </View>
          ) : null}
          {passed.length > 0 ? (
            <View>
              <SectionHeader title={t('pullRequest.screens.passedSection', 'Passed')} />
              <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                <ListRow
                  key="passed"
                  title={t('pullRequest.checksSection.passed', '{{count}} passed', {
                    count: passed.length
                  })}
                  subtitle={foldedNames(passed, t)}
                  leading={<CircleCheck size={20} color={colors.statusGreen} strokeWidth={2} />}
                  accessory={
                    <DisclosureChevron expanded={showPassed} collapsedDeg={0} expandedDeg={180}>
                      <ChevronDown size={16} color={colors.textMuted} strokeWidth={2.2} />
                    </DisclosureChevron>
                  }
                  expanded={showPassed}
                  onPress={() => setShowPassed((value) => !value)}
                />
              </ListGroup>
              <AutoHeight open={showPassed}>
                <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                  {/* Draws the hairline under the row above. */}
                  <View key="top" />
                  {passed.map((check) => (
                    <CheckRow key={prCheckKey(check)} check={check} tone="passed" />
                  ))}
                </ListGroup>
              </AutoHeight>
            </View>
          ) : null}
          {other.length > 0 ? (
            <View>
              <SectionHeader title={t('pullRequest.screens.neutralSection', 'Neutral')} />
              <ListGroup style={styles.plain} separatorInset={LIST_LEADING_INSET}>
                {other.map((check) => (
                  <CheckRow key={prCheckKey(check)} check={check} tone="other" />
                ))}
              </ListGroup>
            </View>
          ) : null}
          {/* Too old to start agents: one quiet line, with its Update link, after every check. */}
          {failing.length + cancelled.length > 0 && !canFix ? (
            <View style={styles.notes}>
              <AgentLaunchNotice
                availability={tab.triage.availability}
                success={null}
                error={null}
                warning={null}
                undeliveredPrompt={null}
                errorStyle={styles.footnote}
              />
            </View>
          ) : null}
        </ScrollView>
      )}
    </ScreenFrame>
  )
}

function EmptyChecks({ pr, t }: { pr: PRInfo; t: Translate }) {
  const waiting = isCompletePRCheckOwner(pr) ? pr.checksSummary?.actionRequired : undefined
  return waiting ? (
    <MobileStateView icon={CircleAlert} title={checksNeedActionLabel(waiting, t)} />
  ) : (
    <MobileStateView
      icon={CircleMinus}
      title={t('pullRequest.checksSection.noChecks', 'No checks')}
    />
  )
}

function foldedNames(checks: PRCheckDetail[], t: Translate): string {
  const shown = checks.slice(0, 3).map((check) => check.name)
  const rest = checks.length - shown.length
  return rest > 0
    ? t('pullRequest.screens.namesAndMore', '{{names}} and {{count}} more', {
        names: shown.join(', '),
        count: rest
      })
    : shown.join(', ')
}

function ChecksLoadError({
  tab,
  error,
  bottomInset
}: Pick<ScreenProps, 'tab' | 'bottomInset'> & { error: string }) {
  const t = useMobileTranslation()
  // The tab keeps the error until checks arrive, so the wait is tracked here.
  const [retrying, setRetrying] = useState(false)
  const retry = () => {
    setRetrying(true)
    void tab.refetch({ includeDetails: true, refresh: true }).finally(() => setRetrying(false))
  }
  return retrying ? (
    <MobileStateView loading title={t('common.loading', 'Loading…')} bottomInset={bottomInset} />
  ) : (
    <MobileLoadErrorState error={error} onRetry={retry} bottomInset={bottomInset} />
  )
}

// A bar split by outcome, then the counts in words, so the state reads before any row.
function ChecksSummary({
  failing,
  cancelled,
  waiting,
  running,
  passed,
  live,
  t
}: {
  failing: number
  cancelled: number
  waiting: number
  running: number
  passed: number
  // The screen polls while it is open, so it says so instead of offering a refresh button.
  live: boolean
  t: Translate
}) {
  const styles = useThemedStyles(stylesSheet)
  const pending = waiting + running
  if (failing + cancelled + pending + passed === 0) {
    return null
  }
  const rest = [
    cancelled > 0 ? `${cancelled} ${t('pullRequest.checkStatus.cancelled', 'Cancelled')}` : null,
    waiting > 0 ? checksNeedActionLabel(waiting, t) : null,
    running > 0 ? t('pullRequest.screens.running', '{{count}} running', { count: running }) : null,
    passed > 0 ? t('pullRequest.checksSection.passed', '{{count}} passed', { count: passed }) : null
  ].filter(Boolean)
  return (
    <View style={styles.summary}>
      <View style={styles.bar}>
        {failing > 0 ? (
          <View style={[styles.segment, styles.segmentFailing, { flex: failing }]} />
        ) : null}
        {cancelled > 0 ? (
          <View style={[styles.segment, styles.segmentCancelled, { flex: cancelled }]} />
        ) : null}
        {pending > 0 ? (
          <View style={[styles.segment, styles.segmentRunning, { flex: pending }]} />
        ) : null}
        {passed > 0 ? (
          <View style={[styles.segment, styles.segmentPassed, { flex: passed }]} />
        ) : null}
      </View>
      <View style={styles.countsRow}>
        <Text style={styles.counts}>
          {failing > 0 ? (
            <Text style={styles.countsFailing}>
              {t('pullRequest.checksSection.failing', '{{count}} failing', { count: failing })}
            </Text>
          ) : null}
          {failing > 0 && rest.length > 0 ? ' · ' : ''}
          {rest.join(' · ')}
        </Text>
        {live ? (
          <View style={styles.live}>
            <View style={styles.liveDot} />
            <Text style={styles.liveText}>{t('pullRequest.screens.live', 'Live')}</Text>
          </View>
        ) : null}
      </View>
    </View>
  )
}

const CHECK_ROW_ICONS = {
  waiting: CircleAlert,
  running: LoaderCircle,
  passed: CircleCheck,
  other: CircleMinus
}

function CheckRow({
  check,
  tone,
  subtitle
}: {
  check: PRCheckDetail
  tone: keyof typeof CHECK_ROW_ICONS
  subtitle?: string
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const Icon = CHECK_ROW_ICONS[tone]
  const color =
    tone === 'running' || tone === 'waiting'
      ? colors.statusAmber
      : tone === 'passed'
        ? colors.statusGreen
        : colors.textMuted
  const url = check.url
  return (
    <ListRow
      title={check.name}
      subtitle={subtitle}
      leading={<Icon size={20} color={color} strokeWidth={2} />}
      // It opens GitHub, not a screen here: an outward arrow, not a chevron.
      accessory={
        url ? <ArrowUpRight size={15} color={colors.textMuted} strokeWidth={2.2} /> : undefined
      }
      onPress={url ? () => openExternalLink(url) : undefined}
      accessibilityRole={url ? 'link' : undefined}
      accessibilityLabel={
        url
          ? t('pullRequest.checksSection.openOnWeb', 'Open {{name}} on the web', {
              name: check.name
            })
          : check.name
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  plain: { backgroundColor: 'transparent', borderRadius: 0 },
  summary: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm },
  bar: { flexDirection: 'row', gap: 3, height: 4 },
  segment: { borderRadius: radii.pill },
  segmentFailing: { backgroundColor: colors.statusRed },
  segmentRunning: { backgroundColor: colors.statusAmber },
  segmentCancelled: { backgroundColor: colors.textMuted },
  segmentPassed: { backgroundColor: colors.statusGreen },
  counts: { ...type.meta, flexShrink: 1, color: colors.textSecondary },
  countsFailing: { color: colors.statusRed, fontWeight: '600' },
  countsRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  live: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  liveDot: { width: 6, height: 6, borderRadius: radii.pill, backgroundColor: colors.statusGreen },
  liveText: { ...type.meta, color: colors.textSecondary },
  notes: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  error: { ...type.footnote, color: colors.statusRed },
  // A fact about the host, not a failure.
  footnote: { ...type.footnote, color: colors.textMuted }
}))
