import { useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  CircleCheck,
  CircleMinus,
  LoaderCircle,
  RotateCw
} from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { openExternalLink } from '../../../../platform/external-links/external-link'
import type { PRCheckDetail } from '../../../../../../src/shared/github/checks/check-types'
import { isBrokenCheck } from '../../../../../../src/shared/source-control/checks/pr-checks-fix-prompt'
import { sortChecksBySeverity } from '../../../../../../src/shared/source-control/checks/pr-check-severity-order'
import { buildPrFixChecksPrompt } from '../../agent-launch/pr-ai-triage-prompt'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import { AgentLaunchNotice } from '../../../../agents/presentation/AgentLaunchNotice'
import { checkOutcome, prCheckKey } from './pr-checks-presentation'
import { NotReady, ScreenFrame, type ScreenProps } from '../pr-tab-screen-frame'
import { useHostProtocolGates } from '../../../../components/host-connection/host-protocol-gates-context'
import { useMobileLaunchAgentLabel } from '../../../../session/agent-launch/use-mobile-launch-agent-label'
import { readyPrData } from '../use-mobile-pr-tab'
import { PrCheckFailureRow } from './PrCheckFailureRow'
import { ScrollView, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { IconButton } from '../../../../ui/components/IconButton'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import { Icon, type UiIcon } from '../../../../ui/icon'
import { textStyles } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { checkOutcomeTone, toneColorName, type CheckTone } from '../../status/pr-status-tone'

// Room under the last section.
const PAGE_END_SPACE = 16

const PREFETCHED_FAILURES = 3

export function PrChecksScreen({ tab, onBack, bottomInset = 0 }: ScreenProps) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const data = readyPrData(tab)
  const { checkDetails: cache, ensureCheckDetail: ensure } = tab
  const checks = useMemo(() => sortChecksBySeverity(data?.checks ?? []), [data?.checks])
  // Display follows the shared verdict (approval gates fail too); Fix and Rerun only offer what the host reruns.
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
  const running = checks.filter((check) => checkOutcome(check) === 'pending')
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
    initialDetails.forEach(ensure)
  }, [ensure, initialDetails])

  const fixChecks = (target: PRCheckDetail[]) => {
    if (data) {
      const { client, worktreeId } = tab
      void tab.triage.launch('fix-checks', () =>
        buildPrFixChecksPrompt({ client, worktreeId, pr: data.pr, checks: target })
      )
    }
  }
  const notice = tab.triage.noticeFor('fix-checks')
  // The host reruns every failed check at once, so that is one action for the screen, not one per row.
  const rerunnable = [...failing, ...cancelled].some(isBrokenCheck)

  return (
    <ScreenFrame
      title={t('pullRequest.checksSection.title', 'Checks')}
      subtitle={data ? `#${data.pr.number}` : undefined}
      onBack={onBack}
      trailing={
        data && rerunnable ? (
          <IconButton
            icon={RotateCw}
            onPress={tab.actions.rerunFailingChecks}
            disabled={tab.actions.isBusy({ kind: 'rerun' })}
            accessibilityLabel={t('pullRequest.screens.rerunFailed', 'Rerun failed checks')}
          />
        ) : undefined
      }
    >
      {!data ? (
        <NotReady tab={tab} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: bottomInset + PAGE_END_SPACE }}>
          <ChecksSummary
            failing={failing.length}
            cancelled={cancelled.length}
            running={running.length}
            passed={passed.length}
            live={tab.polling}
            t={t}
          />
          {data.checksError ? (
            <Text variant="footnote" tone="danger" className="px-4 pt-2">
              {data.checksError}
            </Text>
          ) : null}
          {data.checks.length === 0 && !data.checksError ? (
            <EmptyState
              icon={CircleMinus}
              title={t('pullRequest.checksSection.noChecks', 'No checks')}
              className="py-12"
            />
          ) : null}
          {[
            { label: t('pullRequest.screens.failing', 'Failing'), checks: failing },
            { label: t('pullRequest.checkStatus.cancelled', 'Cancelled'), checks: cancelled }
          ]
            .filter((section) => section.checks.length > 0)
            .map((section) => (
              <ListSection key={section.label} variant="plain" header={section.label}>
                {section.checks.map((check) => (
                  <PrCheckFailureRow
                    key={prCheckKey(check)}
                    initiallyOpen={initialDetails.has(prCheckKey(check))}
                    onOpen={() => ensure(check)}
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
              </ListSection>
            ))}
          {failing.length + cancelled.length > 0 && (canFix || tab.actions.error) ? (
            <View className="gap-2 px-4 pt-3">
              {canFix ? (
                <AgentLaunchNotice
                  availability={tab.triage.availability}
                  success={notice.success}
                  error={notice.error}
                  hostUpdate={notice.hostUpdate}
                  warning={notice.warning}
                  undeliveredPrompt={notice.undeliveredPrompt}
                  opens={notice.opens}
                  // AgentLaunchNotice takes a text style: footnote in danger-text.
                  errorStyle={{ ...textStyles.footnote, color: colors.dangerText }}
                />
              ) : null}
              {tab.actions.error ? (
                <Text variant="footnote" tone="danger">
                  {tab.actions.error}
                </Text>
              ) : null}
            </View>
          ) : null}
          {running.length > 0 ? (
            <ListSection
              variant="plain"
              header={t('pullRequest.screens.runningSection', 'Running')}
            >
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
            </ListSection>
          ) : null}
          {passed.length > 0 ? (
            <ListSection variant="plain" header={t('pullRequest.screens.passedSection', 'Passed')}>
              <ListRow
                key="passed"
                title={t('pullRequest.checksSection.passed', '{{count}} passed', {
                  count: passed.length
                })}
                subtitle={showPassed ? undefined : foldedNames(passed, t)}
                leading={{
                  kind: 'custom',
                  node: <StatusGlyph icon={CircleCheck} tone="success" />,
                  width: 24
                }}
                trailing={
                  <DisclosureChevron expanded={showPassed} collapsedDeg={0} expandedDeg={180}>
                    <Icon icon={ChevronDown} size={20} color={colors.faintForeground} />
                  </DisclosureChevron>
                }
                onPress={() => setShowPassed((value) => !value)}
              />
              {showPassed
                ? passed.map((check) => (
                    <CheckRow key={prCheckKey(check)} check={check} tone="passed" />
                  ))
                : null}
            </ListSection>
          ) : null}
          {other.length > 0 ? (
            <ListSection
              variant="plain"
              header={t('pullRequest.screens.neutralSection', 'Neutral')}
            >
              {other.map((check) => (
                <CheckRow key={prCheckKey(check)} check={check} tone="other" />
              ))}
            </ListSection>
          ) : null}
          {/* Too old to start agents: one quiet line, with its Update link, after every check. */}
          {failing.length + cancelled.length > 0 && !canFix ? (
            <View className="gap-2 px-4 pt-3">
              <AgentLaunchNotice
                availability={tab.triage.availability}
                success={null}
                error={null}
                warning={null}
                undeliveredPrompt={null}
                // A fact about the host, not a failure: footnote in muted.
                errorStyle={{ ...textStyles.footnote, color: colors.mutedForeground }}
              />
            </View>
          ) : null}
        </ScrollView>
      )}
    </ScreenFrame>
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

// A bar split by outcome, then the counts in words, so the state reads before any row.
function ChecksSummary({
  failing,
  cancelled,
  running,
  passed,
  live,
  t
}: {
  failing: number
  cancelled: number
  running: number
  passed: number
  // The screen polls while it is open, so it says so instead of offering a refresh button.
  live: boolean
  t: Translate
}) {
  if (failing + cancelled + running + passed === 0) {
    return null
  }
  const rest = [
    cancelled > 0 ? `${cancelled} ${t('pullRequest.checkStatus.cancelled', 'Cancelled')}` : null,
    running > 0 ? t('pullRequest.screens.running', '{{count}} running', { count: running }) : null,
    passed > 0 ? t('pullRequest.checksSection.passed', '{{count}} passed', { count: passed }) : null
  ].filter(Boolean)
  return (
    <View className="gap-2 px-4 pt-2">
      {/* Paper's 4 pt bar, split by outcome; each share is a runtime flex. */}
      <View className="h-1 flex-row gap-0.5">
        {failing > 0 ? <View className="rounded-full bg-danger" style={{ flex: failing }} /> : null}
        {cancelled > 0 ? (
          <View className="rounded-full bg-muted-foreground" style={{ flex: cancelled }} />
        ) : null}
        {running > 0 ? (
          <View className="rounded-full bg-warning" style={{ flex: running }} />
        ) : null}
        {passed > 0 ? <View className="rounded-full bg-success" style={{ flex: passed }} /> : null}
      </View>
      <View className="flex-row items-center gap-2">
        <Text variant="footnote" tone="muted" className="shrink">
          {failing > 0 ? (
            <Text variant="footnote" tone="danger" weight="semibold">
              {t('pullRequest.checksSection.failing', '{{count}} failing', { count: failing })}
            </Text>
          ) : null}
          {failing > 0 && rest.length > 0 ? ' · ' : ''}
          {rest.join(' · ')}
        </Text>
        {live ? (
          <View className="ml-auto flex-row items-center gap-1">
            <View className="size-1.5 rounded-full bg-success" />
            <Text variant="footnote" tone="muted">
              {t('pullRequest.screens.live', 'Live')}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  )
}

// A 20 status icon in its tone's colour, centred in the row's 24 leading slot.
function StatusGlyph({ icon, tone }: { icon: UiIcon; tone: CheckTone }) {
  const colors = useUiColors()
  return (
    <View className="w-6 items-center">
      <Icon icon={icon} size={20} color={colors[toneColorName(tone)]} />
    </View>
  )
}

function CheckRow({
  check,
  tone,
  subtitle
}: {
  check: PRCheckDetail
  tone: 'running' | 'passed' | 'other'
  subtitle?: string
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const glyph = tone === 'running' ? LoaderCircle : tone === 'passed' ? CircleCheck : CircleMinus
  const url = check.url
  return (
    <ListRow
      title={check.name}
      subtitle={subtitle}
      leading={{
        kind: 'custom',
        node: <StatusGlyph icon={glyph} tone={checkOutcomeTone(CHECK_OUTCOME[tone])} />,
        width: 24
      }}
      // It opens GitHub, not a screen here: an outward arrow, not a chevron.
      trailing={
        url ? <Icon icon={ArrowUpRight} size={20} color={colors.faintForeground} /> : undefined
      }
      onPress={url ? () => openExternalLink(url) : undefined}
      role={url ? 'link' : undefined}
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

const CHECK_OUTCOME = { running: 'pending', passed: 'success', other: 'neutral' } as const
