import {
  isPerfPrereleaseAppVersion,
  isPrereleaseAppVersion
} from '../../../../../src/shared/app-lifecycle/identity/app-version'
import type { RemoteServerUpdaterSnapshot } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import {
  describeRemoteServerUpdateError,
  type RemoteServerUpdateEntry
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-entry'
import {
  assertMatchingRemoteRuntimeId,
  downloadRemoteServerUpdate,
  type RemoteServerUpdateStageTransport
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-update-stages'
import {
  pollRemoteServerUpdater,
  RemoteServerUpdaterStatusError
} from '../../../../../src/shared/remote-runtime/host-updates/remote-server-updater-polling'
import { PHONE_UPDATE_TIMING, startEntry, withoutInstall } from './host-orca-update-entry'
import { offeredOrcaVersion } from './host-orca-update-snapshot'

/** Runs a fresh update check on the host's current runtime after a stale-runtime refusal. */
export async function runHostOrcaUpdateRecheck(
  hostId: string,
  name: string,
  current: { entry: RemoteServerUpdateEntry | null; snapshot: RemoteServerUpdaterSnapshot | null },
  transport: RemoteServerUpdateStageTransport,
  callbacks: {
    onProgress: (entry: RemoteServerUpdateEntry) => void
    onSnapshot: (snapshot: RemoteServerUpdaterSnapshot) => void
    onAvailable: () => void
  }
): Promise<RemoteServerUpdateEntry> {
  const base = current.entry
    ? { ...withoutInstall(current.entry), name }
    : startEntry(hostId, name, current.snapshot!)
  callbacks.onProgress({ ...base, phase: 'checking', progress: null, error: null })
  const target = current.entry?.targetVersion ?? offeredOrcaVersion(current.snapshot)
  let failedBase = base
  let receivedFreshSnapshot = false
  try {
    const first = await transport.check(hostId, {
      includePrerelease: target !== null && isPrereleaseAppVersion(target),
      includePerfPrerelease: target !== null && isPerfPrereleaseAppVersion(target),
      ...(target && current.snapshot?.pinnedVersionSupported ? { targetTag: `v${target}` } : {})
    })
    receivedFreshSnapshot = true
    const firstEntry = startEntry(hostId, name, first)
    failedBase = { ...firstEntry, targetVersion: firstEntry.targetVersion ?? target }
    if (first.status.state === 'error') {
      callbacks.onSnapshot(first)
      throw new RemoteServerUpdaterStatusError(first.status)
    }
    const checkedRuntimeId = first.runtimeId?.trim() || null
    const checked =
      first.status.state === 'checking'
        ? await pollRemoteServerUpdater(
            hostId,
            transport,
            PHONE_UPDATE_TIMING,
            (s) => s.status.state !== 'checking',
            (s) => assertMatchingRemoteRuntimeId(checkedRuntimeId, s.runtimeId)
          )
        : first
    callbacks.onSnapshot(checked)
    const fresh = startEntry(hostId, name, checked)
    if (checked.status.state === 'available' && checked.status.version !== checked.appVersion) {
      callbacks.onAvailable()
      return fresh
    }
    if (checked.status.state === 'downloading' || checked.status.state === 'downloaded') {
      return await downloadRemoteServerUpdate(fresh, transport, callbacks.onProgress, {
        from: checked,
        timing: PHONE_UPDATE_TIMING
      })
    }
    const upToDate: RemoteServerUpdateEntry = {
      ...fresh,
      phase: 'current',
      targetVersion: checked.appVersion
    }
    callbacks.onProgress(upToDate)
    return upToDate
  } catch (error) {
    const errorText = describeRemoteServerUpdateError(transport, error)
    const failed: RemoteServerUpdateEntry = {
      ...failedBase,
      phase: 'failed',
      progress: null,
      error: errorText,
      ...(errorText === 'remote_update_runtime_changed' || !receivedFreshSnapshot
        ? { needsRecheck: true }
        : {})
    }
    callbacks.onProgress(failed)
    return failed
  }
}
