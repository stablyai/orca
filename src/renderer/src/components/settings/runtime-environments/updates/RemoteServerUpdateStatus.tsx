import type React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Equal,
  Info,
  Loader2,
  ServerOff,
  Wrench
} from 'lucide-react'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getRemoteServerParity,
  type RemoteServerParity
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import { formatUpdateDelayDate } from '../../updates/update-delay-copy'

function parityLabel(parity: RemoteServerParity, t: Translate): string {
  switch (parity) {
    case 'older':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.olderThanClient',
        'Older than this app'
      )
    case 'equal':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.matchesClient',
        'Matches this app'
      )
    case 'newer':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.newerThanClient',
        'Newer than this app'
      )
    case 'unknown':
      return t(
        'auto.components.settings.RemoteServerUpdateDialog.versionUnavailable',
        'Version unavailable'
      )
  }
}

/** A row at rest states only how its version compares; nothing here claims "up to date". */
export function getRemoteServerUpdatePhaseLabel(
  entry: Pick<RemoteServerUpdateEntry, 'phase' | 'currentVersion' | 'clientVersion'>,
  t: Translate = translate
): string {
  switch (entry.phase) {
    case 'checking':
      return t('auto.components.settings.RemoteServerUpdateStatus.checking', 'Checking…')
    case 'available':
      return t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
    case 'unverified':
      return parityLabel(getRemoteServerParity(entry), t)
    case 'manual':
      return t('auto.components.settings.RemoteServerUpdateStatus.manual', 'Manual update')
    case 'offline':
      return t('auto.components.settings.RemoteServerUpdateStatus.offline', 'Offline')
    case 'queued':
      return t('auto.components.settings.RemoteServerUpdateStatus.queued', 'Queued')
    case 'checking-update':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.checkingUpdate',
        'Checking update…'
      )
    case 'downloading':
    case 'downloaded':
      return t('auto.components.settings.RemoteServerUpdateStatus.downloading', 'Downloading…')
    case 'restarting':
      return t('auto.components.settings.RemoteServerUpdateStatus.restarting', 'Restarting…')
    case 'updated':
      return t('auto.components.settings.RemoteServerUpdateStatus.updated', 'Updated')
    case 'failed':
      return t('auto.components.settings.RemoteServerUpdateStatus.failed', 'Update failed')
  }
}

function phaseIcon(entry: RemoteServerUpdateEntry): React.JSX.Element {
  switch (entry.phase) {
    case 'checking':
    case 'queued':
    case 'checking-update':
    case 'restarting':
      return <Loader2 className="animate-spin" />
    case 'downloading':
    case 'downloaded':
      return <Download />
    case 'updated':
      return <CheckCircle2 />
    case 'unverified':
      return entry.hostReport?.kind === 'held' ? (
        <Clock />
      ) : getRemoteServerParity(entry) === 'equal' ? (
        <Equal />
      ) : (
        <Info />
      )
    case 'manual':
      return <Wrench />
    case 'offline':
      return <ServerOff />
    case 'failed':
      return <AlertCircle />
    case 'available':
      return <Download />
  }
}

export function RemoteServerUpdateStatus({
  entry,
  compact = false
}: {
  entry: RemoteServerUpdateEntry
  compact?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const progress =
    entry.phase === 'downloading' && entry.progress !== null
      ? ` ${Math.round(entry.progress)}%`
      : ''
  return (
    <Badge
      variant={entry.phase === 'failed' ? 'destructive' : 'outline'}
      className={compact ? 'px-1.5 text-[11px]' : undefined}
    >
      {phaseIcon(entry)}
      {getRemoteServerUpdatePhaseLabel(entry, t)}
      {progress}
    </Badge>
  )
}

/** The server updater's own answer after a check; a held release keeps its reported date. */
export function getRemoteServerHostReportText(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate,
  intlLocale?: string
): string | null {
  const report = entry.hostReport
  if (!report) {
    return null
  }
  if (report.kind === 'no-offer') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.noOfferHelp',
      'This server’s updater offered no update.'
    )
  }
  const availableAt = Date.parse(report.availableAt)
  return t(
    'auto.components.settings.RemoteServerUpdateStatus.heldReleaseHelp',
    'This server’s update delay holds Orca {{version}}. It becomes eligible on {{date}}.',
    {
      version: report.version,
      date: Number.isFinite(availableAt)
        ? formatUpdateDelayDate(availableAt, intlLocale)
        : report.availableAt
    }
  )
}

export function getRemoteServerManualUpdateHelp(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate
): string {
  if (entry.managedOverSsh) {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.managedOverSshHelp',
      'This desktop updates this server over SSH. Use Update on its row in Remote Orca Servers.'
    )
  }
  // Name why remote updates are off, then what to do instead.
  const support = entry.support
  const headless = support?.installMode === 'unsupported-headless-serve'
  if (support?.reason === 'updater-unavailable') {
    // Mostly orcad, which has no updater; a headless desktop server reports it only before its updater starts.
    return headless
      ? t(
          'auto.components.settings.RemoteServerUpdateStatus.nodeServerHelp',
          'Remote updates are off: this server runs Orca without its built-in updater, as Orca’s Node server (orcad) does. Install the newer Orca release on the server, then restart orca serve.'
        )
      : t(
          'auto.components.settings.RemoteServerUpdateStatus.updaterNotStartedHelp',
          'Remote updates are off: Orca on this server has not started its updater. Restart Orca there and check again, or update it on the server.'
        )
  }
  if (support?.reason === 'manual-service-update-required') {
    return headless
      ? t(
          'auto.components.settings.RemoteServerUpdateStatus.headlessServeHelp',
          'Remote updates are off: this server runs orca serve without an update supervisor, so it cannot restart itself into a new version. Update Orca on the server, then restart its service.'
        )
      : t(
          'auto.components.settings.RemoteServerUpdateStatus.systemPackageHelp',
          'Remote updates are off: Orca on this server was installed by a system package or another installer that has to update it. Update it the way it was installed, for example with apt or dnf for a .deb or .rpm.'
        )
  }
  if (support?.reason === 'unpackaged-build') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.devBuildHelp',
      'Remote updates are off: this server runs a development build. Update it from its source checkout.'
    )
  }
  return t(
    'auto.components.settings.RemoteServerUpdateStatus.legacyHelp',
    'Remote updates are unavailable for this server. Update Orca on the server host.'
  )
}
