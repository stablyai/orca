import { readFile } from 'node:fs/promises'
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
import {
  AUTOMATIC_WORK_RESUME_UNSUPPORTED,
  type AutomaticWorkResumeOutcome,
  type AutomaticWorkResumePreview,
  type AutomaticWorkStatusOutcome
} from '../../../../shared/terminal/pty/admission/spawn-admission-contract'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { HostTerminalPolicy } from '../../admission/host-terminal-policy'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { isDeferredDaemonInitPending } from './daemon-provider-state'
import { deferredDaemonPreviewToken, resolveDaemonPreviewNonce } from './daemon-deferred-preview'

type LocalDaemons = { current: DaemonPtyAdapter; legacy: readonly DaemonPtyAdapter[] }

/** The daemons behind the local provider; null for the in-process fallback, which has no gate. */
export function localDaemons(provider: IPtyProvider): LocalDaemons | null {
  if (provider instanceof DaemonPtyAdapter) {
    return { current: provider, legacy: [] }
  }
  if (
    provider instanceof DaemonPtyRouter ||
    (provider instanceof DegradedDaemonPtyProvider && !provider.isCurrentUnavailable)
  ) {
    return { current: provider.getCurrentAdapter(), legacy: provider.getLegacyAdapters() }
  }
  return null
}

export async function getLocalAutomaticWorkStatus(
  provider: IPtyProvider
): Promise<AutomaticWorkStatusOutcome> {
  const daemons = localDaemons(provider)
  if (daemons) {
    const legacyDaemonNonces = daemons.legacy.flatMap(
      (adapter) => adapter.getLastAuthenticatedDaemonIdentity()?.launchNonce ?? []
    )
    const status = await daemons.current.getAutomaticWorkStatus()
    return status && status !== AUTOMATIC_WORK_RESUME_UNSUPPORTED
      ? { ...status, legacyDaemonNonces }
      : status
  }
  if (!isDeferredDaemonInitPending()) {
    return null
  }
  const daemonNonce = deferredDaemonPreviewToken()
  const markerPath = automaticWorkMarkerPathFor(getDaemonPidPath(getDaemonRuntimeDirPath()))
  const [marker, records] = await Promise.all([
    readFile(markerPath, 'utf8').catch(() => ''),
    readFile(legacyRestoreRecordsPathFor(markerPath), 'utf8')
      .then((contents): unknown => JSON.parse(contents))
      .catch(() => null)
  ])
  const now = Date.now()
  return {
    daemonNonce,
    admission: resolveTerminalSpawnAdmissionMode(),
    mode: decideStartupAutomaticWorkMode(
      parseAutomaticWorkRunMarker(marker),
      readBootIdentity(now),
      now
    ),
    legacyRestores: parseLegacyRestoreRecords(records, now)
  }
}

// A stale current preview must not clear any of the legacy hosts either.
export async function resumeLocalAutomaticWork(
  provider: IPtyProvider,
  { daemonNonce, legacyDaemonNonces }: AutomaticWorkResumePreview
): Promise<AutomaticWorkResumeOutcome> {
  const daemons = localDaemons(provider)
  if (!daemons) {
    return null
  }
  const current = await daemons.current.resumeAutomaticWork(resolveDaemonPreviewNonce(daemonNonce))
  await Promise.allSettled(
    daemons.legacy.flatMap((adapter) => {
      const nonce = adapter.getLastAuthenticatedDaemonIdentity()?.launchNonce
      return nonce && legacyDaemonNonces?.includes(nonce)
        ? [adapter.resumeAutomaticWork(nonce)]
        : []
    })
  )
  return current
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
        return { ...(await policy.status(deferredDaemonPreviewToken())), deferred: true }
      } finally {
        policy.dispose()
      }
    }
    return null
  }
  const request = update
    ? { ...update, daemonNonce: resolveDaemonPreviewNonce(update.daemonNonce) }
    : undefined
  return (await daemons.current.terminalLimit(request)) ?? null
}
