import type React from 'react'
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Download,
  Info,
  Loader2,
  ServerOff,
  Wrench
} from 'lucide-react'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase
} from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { isRemoteServerCurrentButOlderThanClient } from '../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
import { Badge } from '@/components/ui/badge'
import { describeServerTooOld } from '@/runtime/hosts/display/runtime-host-copy'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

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

/** The row's status text; a server at rest that is behind this app is never called "Up to date". */
export function getRemoteServerUpdateEntryLabel(
  entry: RemoteServerUpdateEntry,
  t: Translate = translate
): string {
  if (entry.waiting) {
    return t('updates.installBlock.waitingLabel', 'Update waiting')
  }
  return isRemoteServerCurrentButOlderThanClient(entry)
    ? t('auto.components.settings.RemoteServerUpdateStatus.olderThanClient', 'Older than this app')
    : getRemoteServerUpdatePhaseLabel(entry.phase, t)
}

function phaseIcon(phase: RemoteServerUpdatePhase): React.JSX.Element {
  switch (phase) {
    case 'checking':
    case 'queued':
    case 'checking-update':
    case 'restarting':
      return <Loader2 className="animate-spin" />
    case 'downloading':
    case 'downloaded':
      return <Download />
    case 'current':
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
      variant={entry.phase === 'failed' && !entry.waiting ? 'destructive' : 'outline'}
      className={compact ? 'px-1.5 text-[11px]' : undefined}
    >
      {entry.waiting ? (
        <Clock3 />
      ) : isRemoteServerCurrentButOlderThanClient(entry) ? (
        <Info />
      ) : (
        phaseIcon(entry.phase)
      )}
      {getRemoteServerUpdateEntryLabel(entry, t)}
      {progress}
    </Badge>
  )
}

export function isOldOrcadManualUpdate(entry: RemoteServerUpdateEntry): boolean {
  return (
    entry.isLinuxOrcad === true &&
    entry.support?.installMode === 'unsupported-headless-serve' &&
    entry.support.reason === 'updater-unavailable' &&
    entry.support.manualOnly !== true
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
  if (entry.serverTooOld) {
    return describeServerTooOld(entry.name, t)
  }
  const support = entry.support
  const headless = support?.installMode === 'unsupported-headless-serve'
  if (support?.reason === 'updater-unavailable') {
    if (isOldOrcadManualUpdate(entry)) {
      return t(
        'auto.components.settings.RemoteServerUpdateStatus.oldOrcadUpdateHelp',
        "This server is on an older version that doesn't support cross-machine updates. Update it once on the server itself, then you can update it from here."
      )
    }
    return headless
      ? t(
          'auto.components.settings.RemoteServerUpdateStatus.nodeServerHelp',
          'Install the newer Orca release on the server, then restart orca serve.'
        )
      : t(
          'auto.components.settings.RemoteServerUpdateStatus.updaterNotStartedHelp',
          'Orca on this server has not started its updater. Restart Orca there and check again, or update it on the server.'
        )
  }
  if (support?.reason === 'manual-service-update-required') {
    return headless
      ? t(
          'auto.components.settings.RemoteServerUpdateStatus.headlessServeHelp',
          'This server runs orca serve without an update supervisor. Update Orca on the server, then restart its service.'
        )
      : t(
          'auto.components.settings.RemoteServerUpdateStatus.systemPackageHelp',
          'Update Orca on the server with its package manager, for example apt or dnf for a .deb or .rpm.'
        )
  }
  if (support?.reason === 'pinned-update-unsupported') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.pinnedUpdateUnsupportedHelp',
      'This server is too old to enforce your team’s update policy. Update Orca on the server once to enable automatic updates.'
    )
  }
  if (support?.reason === 'updates-disabled-by-policy') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.updatesDisabledByPolicyHelp',
      'Your team disabled Orca updates.'
    )
  }
  if (support?.reason === 'disabled-by-host-policy') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.disabledByHostPolicyHelp',
      'This server’s administrator turned off Orca updates.'
    )
  }
  if (support?.reason === 'unpackaged-build') {
    return t(
      'auto.components.settings.RemoteServerUpdateStatus.devBuildHelp',
      'This server runs a development build. Update it from its source checkout.'
    )
  }
  return t(
    'auto.components.settings.RemoteServerUpdateStatus.legacyHelp',
    'Update Orca on the server host.'
  )
}
