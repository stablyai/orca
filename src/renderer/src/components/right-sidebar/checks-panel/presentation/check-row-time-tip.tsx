import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import {
  checkRunDurationMs,
  formatAge,
  formatElapsed,
  formatRunDuration,
  useCheckRunNow
} from './check-run-time'

/** The row's status word per rank; passed rows carry no word. */
export function checkWord(check: PRCheckDetail, rank: number, t: Translate): string | null {
  const conclusion = check.conclusion?.toLowerCase()
  // Awaiting approval is not queued, and neutral or allowed-failure runs are not skipped: no word.
  if (conclusion === 'action_required' || conclusion === 'neutral') {
    return null
  }
  return rank === 0
    ? t('pullRequestSidebar.checkFailed', 'Failed')
    : rank === 1
      ? t('pullRequestSidebar.checkRunning', 'Running')
      : rank === 2
        ? t('pullRequestSidebar.queued', 'Queued')
        : rank === 3
          ? t('pullRequestSidebar.checkCancelled', 'Cancelled')
          : rank === 4 && conclusion === 'skipped'
            ? t('pullRequestSidebar.checkSkipped', 'Skipped')
            : null
}

const parseMs = (iso: string | undefined) => {
  const v = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(v) ? v : null
}

/** The finished check's status in its tooltip; null when the tooltip has none. */
function finishedStatus(check: PRCheckDetail, rank: number, t: Translate): string | null {
  return check.gitlabAllowedFailure && check.conclusion?.toLowerCase() === 'neutral'
    ? t('pullRequestSidebar.checkFailed', 'Failed')
    : rank === 5
      ? t('pullRequestSidebar.checkPassed', 'Passed')
      : checkWord(check, rank, t)
}

/** Whether checkTimeLine has a line, without formatting it. */
export function hasCheckTimeLine(check: PRCheckDetail, rank: number, t: Translate): boolean {
  if (check.notLatestCommitSha || (rank === 1 && parseMs(check.startedAt) !== null)) {
    return true
  }
  if (check.status !== 'completed' || !finishedStatus(check, rank, t)) {
    return false
  }
  const ran = checkRunDurationMs(check)
  return (ran !== null && ran >= 1000) || parseMs(check.completedAt) !== null
}

/** One tooltip line: how long the check ran and when it finished, or how long it has been running. */
export function checkTimeLine(
  check: PRCheckDetail,
  rank: number,
  nowMs: number,
  t: Translate,
  intlLocale: string
): string | null {
  const startedMs = parseMs(check.startedAt)
  const commit = check.notLatestCommitSha
    ? t(
        'auto.components.right.sidebar.checks.panel.runTime.notLatestCommitDetail',
        'Ran on commit {{sha}}, not the latest commit',
        { sha: check.notLatestCommitSha.slice(0, 8) }
      )
    : null
  let timed: string | null = null
  if (rank === 1 && startedMs !== null) {
    timed = t('pullRequestSidebar.checkRunningTime', 'Running for {{duration}}', {
      duration: formatElapsed(nowMs - startedMs, intlLocale)
    })
  } else if (check.status === 'completed') {
    const status = finishedStatus(check, rank, t)
    const ran = checkRunDurationMs(check)
    const duration = ran !== null && ran >= 1000 ? formatRunDuration(ran, intlLocale) : null
    const doneMs = parseMs(check.completedAt)
    const age = doneMs === null ? null : formatAge(nowMs - doneMs, t, intlLocale)
    timed = !status
      ? null
      : duration && age
        ? t(
            'pullRequestSidebar.checkFinishedTime',
            '{{status}} after {{duration}} · finished {{age}}',
            { status, duration, age }
          )
        : age
          ? t('pullRequestSidebar.checkFinishedAge', '{{status}} · finished {{age}}', {
              status,
              age
            })
          : duration
            ? t('pullRequestSidebar.checkFinishedAfter', '{{status}} after {{duration}}', {
                status,
                duration
              })
            : null
  }
  return [timed, commit].filter(Boolean).join(' · ') || null
}

/** Mounted only while the tooltip is open, so its clock runs only then. */
export function CheckTimeTip({ check, rank }: { check: PRCheckDetail; rank: number }) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const nowMs = useCheckRunNow(true)
  return <>{checkTimeLine(check, rank, nowMs, t, intlLocale)}</>
}
