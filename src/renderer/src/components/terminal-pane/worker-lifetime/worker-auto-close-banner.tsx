import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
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

/** The worker lifetime strip is shared by terminals and chats. */
export function workerAutoCloseBannerProps(
  state: WorkerAutoCloseState | null,
  nowMs: number,
  keepOpen: () => void,
  t: Translate,
  environmentId: string | null = null
): PaneTopBannerProps | null {
  if (state?.kept && state.retention) {
    const { keepOpenSource, manualRelease } = state.retention
    const title =
      keepOpenSource === 'default'
        ? t('components.orchestration.workerAutoClose.defaultKeep', 'Kept open by default')
        : keepOpenSource === 'explicit' || keepOpenSource === 'user'
          ? t('components.orchestration.workerAutoClose.explicitKeep', 'Kept open by request')
          : t('components.orchestration.workerAutoClose.unknownKeep', 'Kept open · source unknown')
    const command = manualRelease && environmentId === null ? manualRelease.join(' ') : undefined
    return {
      tone: 'quiet',
      title,
      primaryAction: command ? (
        <CopyTextButton
          text={command}
          size="xs-compact"
          showLabel
          label={t('components.orchestration.workerAutoClose.copyRelease', 'Copy release command')}
        />
      ) : null
    }
  }
  if (!state || state.kept) {
    return null
  }
  const minutes = Math.round(WORKER_AUTO_CLOSE_GRACE_MS / 60_000)
  const countdown =
    state.closesAt === null ? null : formatWorkerAutoCloseCountdown(state.closesAt, nowMs)
  const boundTo = state.boundTo
  const title = boundTo ? (
    <BoundWorkerTitle
      key="bound-worker"
      boundTo={boundTo}
      countdown={countdown}
      environmentId={environmentId}
    />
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
