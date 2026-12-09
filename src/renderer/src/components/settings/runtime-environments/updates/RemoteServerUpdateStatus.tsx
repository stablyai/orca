import type React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Equal,
  Info,
  Loader2,
  ServerOff,
  Wrench
} from 'lucide-react'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { getRemoteServerParity } from '../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

/** Nothing verifies the server's channel or feed, so a row at rest states only version parity. */
function parityLabel(
  entry: Pick<RemoteServerUpdateEntry, 'currentVersion' | 'clientVersion'>,
  t: Translate
): string {
  switch (getRemoteServerParity(entry)) {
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

export function getRemoteServerUpdatePhaseLabel(
  entry: Pick<RemoteServerUpdateEntry, 'phase' | 'currentVersion' | 'clientVersion'>,
  t: Translate = translate
): string {
  switch (entry.phase) {
    case 'checking':
      return t('auto.components.settings.RemoteServerUpdateStatus.checking', 'Checking…')
    case 'available':
      return t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
    case 'current':
      return parityLabel(entry, t)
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
    case 'current':
      return getRemoteServerParity(entry) === 'equal' ? <Equal /> : <Info />
    case 'updated':
      return <CheckCircle2 />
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

export function getRemoteServerManualUpdateHelp(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate
): string {
  if (entry.managedOverSsh) {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.managedOverSshRowMenuHelp',
      'This desktop updates this server over SSH. In Remote Orca Servers, choose Update Orca on this host in its ⋯ menu.'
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
  if (support?.reason === 'pinned-update-unsupported') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.pinnedUpdateUnsupportedHelp',
      'Remote updates are off: this server is too old to enforce your team’s update policy. Update Orca on the server manually once to enable automatic updates.'
    )
  }
  if (support?.reason === 'updates-disabled-by-policy') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.updatesDisabledByPolicyHelp',
      'Remote updates are off: your team disabled Orca updates.'
    )
  }
  if (support?.reason === 'disabled-by-host-policy') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.disabledByHostPolicyHelp',
      'Remote updates are off: this server’s administrator turned off Orca updates.'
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
