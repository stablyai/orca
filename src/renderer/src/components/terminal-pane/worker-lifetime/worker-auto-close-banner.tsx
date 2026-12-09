import { Button } from '@/components/ui/button'
import { workerKeepOpenLabel } from '@/runtime/agent-orchestration/worker-auto-close'
import type { Translate } from '@/i18n/use-translate'
import {
  formatWorkerAutoCloseCountdown,
  WORKER_AUTO_CLOSE_GRACE_MS,
  type WorkerAutoCloseState
} from '../../../../../shared/orchestration/workers/worker-auto-close'
import type { PaneTopBannerProps } from '../appearance/pane-top-banner/PaneTopWarningBanner'
import { BoundWorkerTitle } from './BoundWorkerTitle'

const BANNER_PART_SEPARATOR = ' · '

function afterFinishedSeparator(line: string): string | null {
  const index = line.indexOf(BANNER_PART_SEPARATOR)
  return index === -1 ? null : line.slice(index + BANNER_PART_SEPARATOR.length)
}

/** A temporary orchestration worker's banner, the same in a terminal and a chat; null once kept open. */
export function workerAutoCloseBannerProps(
  state: WorkerAutoCloseState | null,
  nowMs: number,
  keepOpen: () => void,
  t: Translate,
  environmentId: string | null = null
): PaneTopBannerProps | null {
  if (!state || state.kept) {
    return null
  }
  const minutes = Math.round(WORKER_AUTO_CLOSE_GRACE_MS / 60_000)
  const countdown =
    state.closesAt === null ? null : formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
  const boundTo = state.boundTo
  const title = boundTo ? (
    <BoundWorkerTitle boundTo={boundTo} countdown={countdown} environmentId={environmentId} />
  ) : countdown === null ? (
    t(
      'components.orchestration.workerAutoClose.bannerRunning',
      'Closes {{minutes}} min after finishing',
      { minutes }
    )
  ) : (
    t(
      'components.orchestration.workerAutoClose.bannerFinished',
      'Finished · closes in {{countdown}}',
      { countdown }
    )
  )
  const clause = typeof title === 'string' ? afterFinishedSeparator(title) : null
  const narrowTitles =
    countdown === null
      ? undefined
      : boundTo
        ? (['compact', 'icon', 'countdown'] as const).map((density) => (
            <BoundWorkerTitle
              key={density}
              boundTo={boundTo}
              countdown={countdown}
              environmentId={environmentId}
              density={density}
            />
          ))
        : clause
          ? [
              <span key="clause" className="inline-block first-letter:uppercase">
                {clause}
              </span>,
              countdown
            ]
          : [countdown]
  return {
    // Why empty while running: one live node that mounts empty is announced reliably when finishing
    // fills it; a pre-filled or re-mounted region may be skipped. The ticking countdown stays outside it.
    announcement:
      state.closesAt === null
        ? ''
        : t(
            'components.orchestration.workerAutoClose.bannerFinishedStatus',
            'Worker finished · closes soon'
          ),
    tone: 'quiet',
    badge: t('components.orchestration.workerAutoClose.badge', 'Worker'),
    badgeTooltip: t(
      'components.orchestration.workerAutoClose.badgeTooltip',
      'Orchestration worker · Orca closes it {{minutes}} min after it finishes',
      { minutes }
    ),
    title,
    narrowTitles,
    actionPlacement: 'start',
    primaryAction: (
      // Why ghost, not ghost-muted: beside the muted title it must read as the action; a terminal pane recolours it to its surface.
      <Button type="button" variant="ghost" size="xs-compact" onClick={keepOpen}>
        <span className="truncate">{workerKeepOpenLabel(t)}</span>
      </Button>
    )
  }
}
