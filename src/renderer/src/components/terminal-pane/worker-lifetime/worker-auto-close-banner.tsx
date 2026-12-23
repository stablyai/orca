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
    state.closesAt === null || state.held
      ? null
      : formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
  const boundTo = state.boundTo
  const title = boundTo ? (
    <BoundWorkerTitle
      key="bound-worker"
      boundTo={boundTo}
      countdown={countdown}
      environmentId={environmentId}
    />
  ) : state.held ? (
    t(
      'components.orchestration.workerAutoClose.bannerHeld',
      'Finished · closes {{minutes}} min after you leave',
      { minutes }
    )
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
  const narrowTitles =
    countdown === null
      ? undefined
      : boundTo
        ? [
            <BoundWorkerTitle
              key="bound-worker"
              boundTo={boundTo}
              countdown={countdown}
              environmentId={environmentId}
              density="compact"
            />
          ]
        : [
            t(
              'components.orchestration.workerAutoClose.bannerFinishedShort',
              'Closes in {{countdown}}',
              { countdown }
            )
          ]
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
    // Why only unbound: a bound terminal is not a worker; its title already names the worker it closes with.
    badge: state.boundTo
      ? undefined
      : t('components.orchestration.workerAutoClose.badge', 'Worker'),
    badgeTooltip: t(
      'components.orchestration.workerAutoClose.badgeTooltip',
      'Orchestration worker'
    ),
    title,
    narrowTitles,
    actionPlacement: 'start',
    primaryAction: (
      // Why ghost, not ghost-muted: beside the muted title it must read as the action; a terminal pane recolours it to its surface.
      <Button type="button" variant="ghost" size="xs-compact" onClick={keepOpen}>
        {workerKeepOpenLabel(t)}
      </Button>
    )
  }
}
