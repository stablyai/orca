import type { Translate } from '@/i18n/use-translate'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { ServerCounts } from './ServerUpdateSummary'
import type { ServerStatusTone } from './UpdateStatusIconBadge'

/** Phases where a started update is still in flight for that server. */
export const UPDATING_PHASES = new Set<RemoteServerUpdateEntry['phase']>([
  'queued',
  'checking-update',
  'downloading',
  'downloaded',
  'restarting'
])

export function getSessionsMayDropLabel(t: Translate): string {
  return t('settings.about.servers.sessionsMayDrop', 'Sessions may drop')
}

/** The armed button's accessible name: the whole question, including the warning. */
export function getServerRestartQuestion(servers: RemoteServerUpdateEntry[], t: Translate): string {
  const question =
    servers.length === 1
      ? t('settings.about.servers.confirmOne', 'Restart {{name}}?', {
          name: servers[0].name
        })
      : t('settings.about.servers.confirmMany', 'Restart {{count}} servers?', {
          count: servers.length
        })
  return `${question} ${t('settings.about.servers.liveMayDrop', 'Live sessions may drop.')}`
}

export function getServerBulkActionCopy(
  eligible: RemoteServerUpdateEntry[],
  totalCount: number,
  t: Translate
): { full: string; narrow: string; restingName: string; armedLabel: string } {
  const count = eligible.length
  const onlyFailed = count > 0 && eligible.every((entry) => entry.phase === 'failed')
  const armedLabel =
    count === 1
      ? t('settings.about.servers.restartOne', 'Restart?')
      : t('settings.about.servers.restartCount', 'Restart {{count}}?', { count })
  if (count === 1) {
    const single = onlyFailed
      ? t('auto.components.settings.RemoteServerUpdateDialog.retry', 'Retry')
      : t('settings.about.action.update', 'Update')
    const restingName = onlyFailed
      ? t('settings.about.servers.retryOne', 'Retry {{name}}', { name: eligible[0].name })
      : t('settings.about.servers.updateOne', 'Update {{name}}', { name: eligible[0].name })
    return { full: single, narrow: single, restingName, armedLabel }
  }
  if (count === totalCount) {
    const full = onlyFailed
      ? t('settings.about.servers.retryAll', 'Retry all')
      : t('settings.about.servers.updateAll', 'Update all')
    const narrow = onlyFailed
      ? t('settings.about.servers.retryAllNarrow', 'Retry all')
      : t('settings.about.servers.updateAllNarrow', 'Update all')
    return { full, narrow, restingName: full, armedLabel }
  }
  const counted = onlyFailed
    ? t('settings.about.servers.retryCount', 'Retry {{count}}', { count })
    : t('settings.about.servers.updateCount', 'Update {{count}}', { count })
  return { full: counted, narrow: counted, restingName: counted, armedLabel }
}

export function getServerStatusHeadline(
  c: ServerCounts,
  checking: boolean,
  checkFailed: boolean,
  t: Translate
): { text: string; tone: ServerStatusTone; leadKey: string } {
  const mk = (text: string, tone: ServerStatusTone, leadKey: string) => ({ text, tone, leadKey })
  const counted = (
    key: string,
    other: string,
    one: string,
    count: number,
    tone: ServerStatusTone,
    leadKey: string
  ) => mk(t(key, other, { count, defaultValue_one: one }), tone, leadKey)
  if (c.updating > 0) {
    return counted(
      'settings.about.servers.headlineUpdating',
      'Updating {{count}} servers',
      'Updating {{count}} server',
      c.updating,
      'accent',
      'updating'
    )
  }
  if (checkFailed && c.available === 0 && c.failed === 0) {
    return mk(
      t('settings.about.servers.headlineCheckFailed', 'Server check failed'),
      'destructive',
      'checkFailed'
    )
  }
  if (c.available > 0 && c.failed > 0) {
    const ready = t('settings.about.servers.readyCount', '{{value0}} ready', {
      value0: c.available
    })
    const failed = t('settings.about.servers.failedCount', '{{value0}} failed', {
      value0: c.failed
    })
    return mk(`${ready} · ${failed}`, 'destructive', 'readyAndFailed')
  }
  if (c.failed > 0) {
    return counted(
      'settings.about.servers.headlineFailed',
      '{{count}} server updates failed',
      '{{count}} server update failed',
      c.failed,
      'destructive',
      'failed'
    )
  }
  if (c.available > 0) {
    return counted(
      'settings.about.servers.headlineReady',
      '{{count}} servers ready to update',
      '{{count}} server ready to update',
      c.available,
      'accent',
      'available'
    )
  }
  if (c.deferred > 0) {
    return counted(
      'settings.about.servers.headlineDeferred',
      '{{count}} server updates deferred',
      '{{count}} server update deferred',
      c.deferred,
      'warning',
      'deferred'
    )
  }
  if (c.older > 0) {
    return counted(
      'settings.about.servers.headlineOlder',
      '{{count}} servers behind this app',
      '{{count}} server behind this app',
      c.older,
      'warning',
      'older'
    )
  }
  if (c.manual > 0) {
    return counted(
      'settings.about.servers.headlineManual',
      '{{count}} servers need a manual update',
      '{{count}} server needs a manual update',
      c.manual,
      'warning',
      'manual'
    )
  }
  if (c.offline > 0 && c.current === 0 && c.newer === 0 && c.checking === 0) {
    return counted(
      'settings.about.servers.headlineOffline',
      '{{count}} servers offline',
      '{{count}} server offline',
      c.offline,
      'muted',
      'offline'
    )
  }
  if (checking && c.current === 0 && c.newer === 0 && c.offline === 0) {
    return mk(
      t('settings.about.servers.headlineChecking', 'Checking paired servers…'),
      'accent',
      'checking'
    )
  }
  if (c.current + c.newer > 0) {
    return counted(
      'settings.about.servers.headlineUpToDate',
      '{{count}} servers up to date',
      '{{count}} server up to date',
      c.current + c.newer,
      'success',
      'current'
    )
  }
  return mk(
    c.total === 1
      ? t('auto.components.settings.GeneralRemoteServerUpdates.serverCountOne', '1 paired server')
      : t(
          'auto.components.settings.GeneralRemoteServerUpdates.serverCount',
          '{{value0}} paired servers',
          { value0: c.total }
        ),
    'default',
    'total'
  )
}
