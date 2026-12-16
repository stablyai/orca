import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import {
  decideStartupAutomaticWorkMode,
  parseAutomaticWorkRunMarker
} from '../../../../shared/terminal/pty/admission/automatic-work-run-marker'
import {
  automaticWorkMarkerPathFor,
  readBootIdentity
} from '../../admission/automatic-work-run-marker-store'
import {
  legacyRestoreRecordsPathFor,
  parseLegacyRestoreRecords
} from '../../admission/legacy-restore-records'
import { resolveTerminalSpawnAdmissionMode } from '../../admission/terminal-spawn-admission-mode'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { getDaemonPidPath } from '../../launch/daemon-spawner'
import type {
  TerminalLimitStatus,
  TerminalLimitUpdate
} from '../../../../shared/terminal/runtime-policy/terminal-limit-policy'
import type {
  AutomaticWorkResumeOutcome,
  AutomaticWorkStatus
} from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { HostTerminalPolicy } from '../../admission/host-terminal-policy'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { isDeferredDaemonInitPending } from './daemon-provider-state'

// A passive preview can be exchanged for live authority only in the host process that issued it.
const deferredTerminalLimitNonce = randomUUID()

type LocalDaemons = { current: DaemonPtyAdapter; legacy: readonly DaemonPtyAdapter[] }

/** The daemons behind the local provider; null for the in-process fallback, which has no gate. */
export function localDaemons(provider: IPtyProvider): LocalDaemons | null {
  if (provider instanceof DaemonPtyAdapter) {
    return { current: provider, legacy: [] }
  }
  if (provider instanceof DaemonPtyRouter || provider instanceof DegradedDaemonPtyProvider) {
    return { current: provider.getCurrentAdapter(), legacy: provider.getLegacyAdapters() }
  }
  return null
}

export async function getLocalAutomaticWorkStatus(
  provider: IPtyProvider
): Promise<AutomaticWorkStatus | null> {
  const daemons = localDaemons(provider)
  if (daemons || !isDeferredDaemonInitPending()) {
    return (await daemons?.current.getAutomaticWorkStatus()) ?? null
  }
  const markerPath = automaticWorkMarkerPathFor(getDaemonPidPath(getDaemonRuntimeDirPath()))
  const [marker, records] = await Promise.all([
    readFile(markerPath, 'utf8').catch(() => ''),
    readFile(legacyRestoreRecordsPathFor(markerPath), 'utf8')
      .then((contents): unknown => JSON.parse(contents))
      .catch(() => null)
  ])
  const now = Date.now()
  return {
    admission: resolveTerminalSpawnAdmissionMode(),
    mode: decideStartupAutomaticWorkMode(
      parseAutomaticWorkRunMarker(marker),
      readBootIdentity(now),
      now
    ),
    legacyRestores: parseLegacyRestoreRecords(records, now)
  }
}

// Resume current and legacy generations; only the current result is authoritative.
export async function resumeLocalAutomaticWork(
  provider: IPtyProvider
): Promise<AutomaticWorkResumeOutcome> {
  const daemons = localDaemons(provider)
  if (!daemons) {
    return null
  }
  const [current] = await Promise.allSettled([
    daemons.current.resumeAutomaticWork(),
    ...daemons.legacy.map((adapter) => adapter.resumeAutomaticWork())
  ])
  if (current.status === 'rejected') {
    throw current.reason
  }
  return current.value
}

export async function localTerminalLimit(
  provider: IPtyProvider,
  update?: TerminalLimitUpdate
): Promise<TerminalLimitStatus | null> {
  const daemons = localDaemons(provider)
  if (!daemons) {
    // Read-only Settings mount on a clean idle deferred boot reads saved/default policy passively without spawning orcad.
    if (update === undefined && isDeferredDaemonInitPending()) {
      const policy = new HostTerminalPolicy()
      try {
        return { ...(await policy.status(deferredTerminalLimitNonce)), deferred: true }
      } finally {
        policy.dispose()
      }
    }
    return null
  }
  if (update && update.daemonNonce === deferredTerminalLimitNonce) {
    const liveStatus = await daemons.current.terminalLimit()
    if (!liveStatus) {
      return null
    }
    return (
      (await daemons.current.terminalLimit({
        maxTerminals: update.maxTerminals,
        daemonNonce: liveStatus.daemonNonce
      })) ?? null
    )
  }
  return (await daemons.current.terminalLimit(update)) ?? null
}
