import type React from 'react'
import { AlertCircle, CheckCircle2, Clock3, Download, Loader2 } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import { getUpdateInstallBlockGuidance } from '../../maintenance/update-card/update-install-block-guidance'
import type { SkillUpdateRun } from '../../skills/freshness/skill-update-run-store'
import { updatedSkillsLabel } from '@/lib/skills/presentation/skill-plan-op-copy'
import type { AgentCliUpdateHostRow } from '../../../../../shared/agent-launch/installation/agent-cli-update-runs'
import {
  appUpdateFailure,
  type AppUpdateFailure
} from '../../maintenance/update-card/app-update-failure'
import type { AttentionUpdateFact } from './attention-summary'

export type AttentionUpdateId = 'app' | 'servers' | 'outdated-servers' | 'wsl-runtime' | 'skills'

/** One pending update as a popover row; the pill counts these and opens them with their own actions. */
export type AttentionUpdateNotice = Readonly<{
  id: AttentionUpdateId
  /** The app's own state, for the sidebar; the panel shows each product's icon. */
  icon?: React.ReactNode
  name: string
  status: string
  tooltip: string
  /** Failed or waiting on the person, so the pill's dot shows. */
  attention: boolean
  count: number
  /** The status names a failure, so it reads in red. */
  failed?: boolean
  app?: AppUpdateState
}>

export type AppUpdateState = Readonly<{
  phase: 'failed' | AppState['updateStatus']['state']
  version: string | null
  automatic?: boolean
  downloadFailed: boolean
  /** Set when the panel can retry it; every other failure opens the update card. */
  failure: AppUpdateFailure | null
  /** Nothing to retry or watch: alone in the bar, its icon brings the update card back. */
  opensCard: boolean
}>

const ICON = 'size-3.5 shrink-0'

/** The app update card's states the status bar has always surfaced: downloading, ready, failed. */
export function appUpdateNotice(
  status: AppState['updateStatus'],
  t: Translate
): AttentionUpdateNotice | null {
  if (
    status.state === 'idle' ||
    status.state === 'checking' ||
    status.state === 'not-available' ||
    (status.state === 'available' && status.automaticDownload) ||
    (status.state === 'downloaded' && status.teamRestart?.phase === 'snoozed')
  ) {
    return null
  }
  // A pending release means no update exists yet, the same as 'not-available'.
  if (status.state === 'error' && status.messageCode === 'releaseNotReady') {
    return null
  }
  const name = t('statusBar.attention.orca', 'Orca')
  if (status.state === 'available') {
    return {
      id: 'app',
      name,
      status: t('auto.components.UpdateCard.aria.statusAvailable', 'Update available'),
      tooltip: t('statusBar.attention.orcaAvailable', 'Orca v{{version}} available', {
        version: status.version
      }),
      attention: false,
      count: 1
    }
  }
  if (status.state === 'downloading') {
    const pct = Math.max(0, Math.min(100, Math.round(status.percent)))
    return {
      id: 'app',
      name,
      icon: <Download className={`${ICON} text-muted-foreground`} />,
      status: `${pct}%`,
      tooltip: t(
        'auto.components.status.bar.UpdateStatusSegment.248ee5d8ef',
        'Orca v{{value0}} downloading… {{value1}}%',
        { value0: status.version, value1: pct }
      ),
      attention: false,
      count: 1
    }
  }
  if (status.state === 'error' && status.installBlock) {
    return {
      id: 'app',
      name,
      icon: <Clock3 className={`${ICON} text-muted-foreground`} />,
      status: t('updates.installBlock.waitingLabel', 'Update waiting'),
      tooltip: getUpdateInstallBlockGuidance(status.installBlock, t).explainer,
      attention: true,
      count: 1
    }
  }
  if (status.state === 'downloaded' && status.installing) {
    return {
      id: 'app',
      name,
      icon: (
        <Loader2
          className={`${ICON} animate-spin text-muted-foreground motion-reduce:animate-none`}
        />
      ),
      status: t('updates.installBlock.preparingLabel', 'Preparing update'),
      tooltip: t(
        'updates.installBlock.preparingSummary',
        'Checking running Orca instances before restarting.'
      ),
      attention: false,
      count: 1
    }
  }
  const linuxRecovery =
    status.state === 'error' && status.recovery?.kind === 'linux-package-install'
      ? status.recovery
      : null
  const readyVersion =
    status.state === 'downloaded' || status.installOnQuit ? status.version : linuxRecovery?.version
  if (readyVersion !== undefined) {
    return {
      id: 'app',
      name,
      icon: <CheckCircle2 className={`${ICON} text-status-success`} />,
      status: t('auto.components.status.bar.UpdateStatusSegment.57a29c3b0e', 'Update ready'),
      tooltip: t(
        'auto.components.status.bar.UpdateStatusSegment.9d13213a56',
        'Orca v{{value0}} ready to install',
        { value0: readyVersion }
      ),
      attention: false,
      count: 1
    }
  }
  return {
    id: 'app',
    name,
    icon: <AlertCircle className={`${ICON} text-status-warning-text`} />,
    status: t('auto.components.status.bar.UpdateStatusSegment.8533c12c3c', 'Update failed'),
    tooltip: t(
      'auto.components.status.bar.UpdateStatusSegment.2201df6987',
      'Update failed — click to see details'
    ),
    attention: true,
    count: 1
  }
}

/** Null while the update card shows it, so the bar never repeats the card. */
export function appUpdateRowNotice(
  status: AppState['updateStatus'],
  installFailure: AppState['updateInstallFailure'],
  /** A retry may first look for a newer release; its row stays while it does. */
  retryingVersion: string | null,
  cardVisible: boolean,
  t: Translate
): AttentionUpdateNotice | null {
  if (cardVisible) {
    return null
  }
  const failure = appUpdateFailure(status, installFailure)
  const checking = status.state === 'checking' && retryingVersion !== null
  const notice = appUpdateNotice(
    failure
      ? { state: 'error', message: failure.detail }
      : checking
        ? { state: 'downloading', version: retryingVersion, percent: 0 }
        : status,
    t
  )
  const version = checking ? retryingVersion : 'version' in status ? status.version : null
  const recovery = status.state === 'error' ? status.recovery : null
  const failed = notice?.attention && !(status.state === 'error' && status.installBlock)
  return (
    notice && {
      ...notice,
      ...(checking ? { status: t('settings.about.status.checking', 'Checking…') } : {}),
      failed,
      app: {
        phase: failed ? 'failed' : status.state,
        version: version ?? recovery?.version ?? null,
        automatic: status.automaticDownload,
        downloadFailed:
          status.state === 'error' &&
          status.failurePhase === 'download' &&
          status.messageCode !== 'macStagingTimeout',
        failure,
        opensCard: !notice.attention && !checking && status.state !== 'downloading'
      }
    }
  )
}

export function serverUpdatesNotice(
  entries: readonly { phase: string }[],
  running: boolean,
  t: Translate
): AttentionUpdateNotice | null {
  const failed = entries.filter((entry) => entry.phase === 'failed').length
  const updated = entries.filter((entry) => entry.phase === 'updated').length
  if (!running && failed === 0 && updated === 0) {
    return null
  }
  const name = t('statusBar.attention.servers', 'Servers')
  if (running) {
    const cohort = entries.filter((entry) =>
      ['queued', 'checking-update', 'downloading', 'restarting', 'updated', 'failed'].includes(
        entry.phase
      )
    ).length
    return {
      id: 'servers',
      name,
      status: t(
        'auto.components.status.bar.RemoteServerUpdateStatusSegment.updating',
        'Updating {{value0}}/{{value1}}',
        { value0: updated + failed, value1: cohort }
      ),
      tooltip: t(
        'auto.components.status.bar.RemoteServerUpdateStatusSegment.updatingTooltip',
        'Remote Orca Server updates are in progress'
      ),
      attention: false,
      count: 1
    }
  }
  if (failed > 0) {
    return {
      id: 'servers',
      name,
      status: t('statusBar.attention.failed', '{{count}} failed', {
        count: failed,
        defaultValue_one: '{{count}} failed'
      }),
      failed: true,
      tooltip: t(
        'auto.components.status.bar.RemoteServerUpdateStatusSegment.failedTooltip',
        'Open Remote Orca Server updates to review and retry'
      ),
      attention: true,
      count: 1
    }
  }
  return {
    id: 'servers',
    name,
    status: t(
      'auto.components.status.bar.RemoteServerUpdateStatusSegment.updatedCount',
      '{{count}} servers updated',
      { count: updated, defaultValue_one: '{{count}} server updated' }
    ),
    tooltip: t(
      'auto.components.status.bar.RemoteServerUpdateStatusSegment.updatedTooltip',
      'Remote Orca Server updates completed'
    ),
    attention: false,
    count: 1
  }
}

export function outdatedServersNotice(
  outdated: readonly (readonly [id: string, name: string])[],
  t: Translate
): AttentionUpdateNotice | null {
  if (outdated.length === 0) {
    return null
  }
  const host = outdated.map(([, server]) => server).join(', ')
  return {
    id: 'outdated-servers',
    name: host,
    status: t('runtime.health.update', 'Update needed'),
    tooltip: t('bots.toolApp.updateHostShort', 'Update Orca on {{host}}', { host }),
    attention: true,
    count: outdated.length
  }
}

/** WSL hosts holding back a runtime update (usually behind live terminals); one row for all. */
export function wslRuntimeUpdatesNotice(
  pendingHostIds: readonly string[],
  t: Translate
): AttentionUpdateNotice | null {
  if (pendingHostIds.length === 0) {
    return null
  }
  return {
    id: 'wsl-runtime',
    name: t('statusBar.attention.wslHosts', 'WSL hosts'),
    status: t('statusBar.attention.wslUpdatesDeferred', '{{count}} updates deferred', {
      count: pendingHostIds.length,
      defaultValue_one: '{{count}} update deferred'
    }),
    tooltip: t(
      'statusBar.attention.wslUpdatesDeferredTooltip',
      'Open WSL hosts to see why and update'
    ),
    attention: false,
    count: pendingHostIds.length
  }
}

export function skillUpdateNotice(run: SkillUpdateRun, t: Translate): AttentionUpdateNotice | null {
  if (run.state === 'idle') {
    return null
  }
  const name = t('statusBar.attention.skills', 'Skills')
  if (run.state === 'running') {
    return {
      id: 'skills',
      name,
      status: t(
        'auto.components.status.bar.SkillUpdateStatusSegment.runningLabel',
        'Updating skills'
      ),
      tooltip:
        run.names.length === 1
          ? t(
              'auto.components.status.bar.SkillUpdateStatusSegment.runningOne',
              'Updating {{value0}}…',
              {
                value0: run.names[0]
              }
            )
          : t(
              'auto.components.status.bar.SkillUpdateStatusSegment.runningSkills',
              'Updating {{count}} skills…',
              {
                count: run.names.length,
                defaultValue_one: 'Updating {{count}} skill…'
              }
            ),
      attention: false,
      count: 1
    }
  }
  if (run.state === 'done' && run.summary.ok && !run.needsAttention) {
    return {
      id: 'skills',
      name,
      status: t(
        'auto.components.status.bar.SkillUpdateStatusSegment.successLabel',
        'Skills updated'
      ),
      tooltip: updatedSkillsLabel(run.summary, t),
      attention: false,
      count: 1
    }
  }
  return {
    id: 'skills',
    name,
    status: t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention'),
    tooltip: t(
      'auto.components.status.bar.SkillUpdateStatusSegment.attentionTooltip',
      'Some skill updates were skipped — click to see details'
    ),
    attention: true,
    count: 1
  }
}

/** The CLI list renders its own rows; the pill only needs how many updates wait and whether one failed. */
export function agentCliUpdatesFact(
  rows: readonly AgentCliUpdateHostRow[]
): AttentionUpdateFact | null {
  if (rows.length === 0) {
    return null
  }
  const failed = rows.filter((row) => row.run?.phase === 'failed').length
  return { attention: failed > 0, count: rows.length, attentionCount: failed }
}
