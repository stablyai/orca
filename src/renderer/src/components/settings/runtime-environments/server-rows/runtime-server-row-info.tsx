import type React from 'react'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { useTranslate } from '@/i18n/use-translate'
import { RemoteServerManualUpdateLabel } from '../updates/RemoteServerManualUpdateLabel'
import { getRuntimeServerOldManualUpdate } from './runtime-server-row-meta'
import {
  getRuntimeServerAvailableUpdateText,
  getRuntimeServerNewerThanAppText,
  getRuntimeServerVersionText
} from './runtime-server-row-presentation'

/** The healthy row's meta line: where it is, its version, and any update it has. */
export function RuntimeServerRowInfo({
  location,
  versionText,
  remoteUpdate,
  managedUpdateAvailable
}: {
  location: string | null
  versionText: string | null
  remoteUpdate: RemoteServerUpdateEntry | undefined
  managedUpdateAvailable: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const availableText =
    getRuntimeServerAvailableUpdateText(remoteUpdate, t) ??
    (managedUpdateAvailable
      ? t('auto.components.settings.RemoteServerUpdateStatus.available', 'Update available')
      : null)
  const availableVersion =
    remoteUpdate?.phase === 'available'
      ? getRuntimeServerVersionText(undefined, remoteUpdate.targetVersion, t)
      : null
  const infoParts = [location, versionText].filter(Boolean)
  const newerThanAppText = getRuntimeServerNewerThanAppText(remoteUpdate, t)
  const oldManualUpdate = getRuntimeServerOldManualUpdate(remoteUpdate, managedUpdateAvailable)
  return (
    // Padding offset by negative margin keeps the (?) focus ring inside the clip without moving the line.
    <span className="-my-0.5 -me-0.5 flex min-w-0 flex-1 shrink-100 items-center gap-1 overflow-hidden py-0.5 pe-0.5">
      {infoParts.length > 0 ? (
        <span className="min-w-0 shrink-100 truncate">{infoParts.join(' · ')}</span>
      ) : null}
      {availableVersion ? (
        <span
          className="max-w-full shrink-0 truncate text-status-warning-text"
          title={availableText ?? undefined}
        >
          {t('auto.components.settings.serverList.updateArrow', '→ {{version}}', {
            version: availableVersion
          })}
        </span>
      ) : availableText ? (
        <span
          className="max-w-full shrink-0 truncate text-status-warning-text"
          title={availableText}
        >
          {availableText}
        </span>
      ) : null}
      {newerThanAppText ? (
        <span className="min-w-0 truncate" title={newerThanAppText}>
          {newerThanAppText}
        </span>
      ) : null}
      {oldManualUpdate ? (
        <>
          {infoParts.length > 0 ? (
            <span aria-hidden className="shrink-0">
              ·
            </span>
          ) : null}
          <RemoteServerManualUpdateLabel entry={oldManualUpdate} />
        </>
      ) : null}
    </span>
  )
}
