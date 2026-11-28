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
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import type { RemoteServerHostReport } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import {
  getRemoteServerParity,
  type RemoteServerParity
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-report'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUpdateDelayDate } from '../../updates/update-delay-copy'

export function getRemoteServerUpdatePhaseLabel(
  phase: RemoteServerUpdatePhase,
  t: Translate = translate
): string {
  switch (phase) {
    case 'checking':
      return t('auto.components.settings.RemoteServerUpdateStatus.checking', 'Checking…')
    case 'available':
      return t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
    case 'current':
      return t('auto.components.settings.RemoteServerUpdateStatus.current', 'Up to date')
    case 'manual':
      return t('auto.components.settings.RemoteServerUpdateStatus.manual', 'Manual update')
    case 'unverified':
      return t(
        'auto.components.settings.RemoteServerUpdateDialog.versionUnavailable',
        'Version unavailable'
      )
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

export function getRemoteServerParityLabel(
  parity: RemoteServerParity,
  t: Translate = translate
): string {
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

/** Rows at rest state parity; only a verified check says "Up to date". */
function showsParity(phase: RemoteServerUpdatePhase): boolean {
  return phase === 'available' || phase === 'manual' || phase === 'unverified'
}

export function getRemoteServerUpdateBadgeLabel(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate
): string {
  return showsParity(entry.phase)
    ? getRemoteServerParityLabel(getRemoteServerParity(entry), t)
    : getRemoteServerUpdatePhaseLabel(entry.phase, t)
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
    case 'available':
      return <Download />
    case 'current':
    case 'updated':
      return <CheckCircle2 />
    case 'manual':
      return <Wrench />
    case 'unverified':
      return entry.hostReport?.kind === 'held' ? (
        <Clock />
      ) : getRemoteServerParity(entry) === 'equal' ? (
        <Equal />
      ) : (
        <Info />
      )
    case 'offline':
      return <ServerOff />
    case 'failed':
      return <AlertCircle />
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
      // A verified "Up to date" stands apart from the neutral parity badges.
      variant={
        entry.phase === 'failed'
          ? 'destructive'
          : entry.phase === 'current'
            ? 'secondary'
            : 'outline'
      }
      className={compact ? 'px-1.5 text-[11px]' : undefined}
    >
      {phaseIcon(entry)}
      {getRemoteServerUpdateBadgeLabel(entry, t)}
      {progress}
    </Badge>
  )
}

function noOfferText(
  report: Extract<RemoteServerHostReport, { kind: 'none' }>,
  parity: RemoteServerParity,
  t: Translate
): string {
  if (report.coversClient && (parity === 'older' || parity === 'unknown')) {
    return t(
      'auto.runtime.remoteServerUpdateErrors.requestedVersionUnavailable',
      'The server updater did not offer the requested Orca version.'
    )
  }
  switch (report.channel) {
    case 'stable':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.noStableOffer',
        'No update offered when checked for stable releases.'
      )
    case 'rc':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.noRcOffer',
        'No update offered when checked for RC releases.'
      )
    case 'perf':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.noPerfOffer',
        'No update offered when checked for perf builds.'
      )
  }
}

/** What this request's check of the server's updater reported, in the server's own versions. */
export function getRemoteServerHostReportText(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate,
  intlLocale?: string
): string | null {
  const report = entry.hostReport
  switch (report?.kind) {
    case undefined:
      // A self-updating server at this app's version was only compared, never asked.
      return entry.phase === 'unverified' &&
        entry.support?.automatic === true &&
        getRemoteServerParity(entry) === 'equal'
        ? t('auto.components.settings.RemoteServerUpdateStatus.notCheckedYet', 'Not checked yet.')
        : null
    case 'offer':
      if (report.installing) {
        return t(
          'auto.components.settings.GeneralUpdateSettingsSection.versionInstalling',
          'Version {{version}} is being installed.',
          { version: report.version }
        )
      }
      if (report.state === 'downloaded') {
        return t(
          'auto.components.settings.GeneralUpdateSettingsSection.versionReadyToInstall',
          'Version {{version}} is ready to install.',
          { version: report.version }
        )
      }
      return report.state === 'downloading'
        ? t(
            'auto.components.settings.GeneralUpdateSettingsSection.downloadingVersion',
            'Downloading version {{version}} ({{percent}}%)…',
            { version: report.version, percent: Math.round(report.percent ?? 0) }
          )
        : null
    case 'none':
      return noOfferText(report, getRemoteServerParity(entry), t)
    case 'held': {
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
    case 'unsupported-system':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.unsupportedSystemHelp',
        'Orca {{version}} requires macOS {{macos}} or later on this server.',
        { version: report.version, macos: report.minimumMacosVersion }
      )
    case 'refused':
      return report.message
    case 'not-run':
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.checkNotRunHelp',
        'The server did not run the check. Check again later.'
      )
  }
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
