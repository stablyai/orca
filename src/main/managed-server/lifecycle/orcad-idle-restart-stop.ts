/**
 * The stop half of restarting an idle orcad in place: under the host lock, recount with terminal
 * admission closed, and stop only at zero terminals, retiring the idle daemon with it. The caller
 * wakes the slot again over its own transport (an SSH restart, or a WSL host relaunch).
 */
import { randomUUID } from 'node:crypto'
import {
  withOrcadActivationLock,
  type OrcadActivationLockControl
} from '../activation/orcad-activation-lock'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { runFencedStop, type updateTerminalCounts } from '../activation/orcad-fenced-stop'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import {
  createOrcadManagedStopRequest,
  readRemoteOrcadManagedStopTarget
} from './orcad-managed-remote-stop'
import { stopIncumbentBehindTerminalBarrier } from './orcad-rollback-terminal-barrier'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const stopTranslate = () => getRuntimeDesktopSurface().translateNotification ?? englishTranslate

export type OrcadIdleRestartStop =
  | { state: 'retired'; version: string }
  /** The surviving daemon still spawns terminals with old attribution. */
  | { state: 'daemon-kept'; version: string; reason: string }
  /** Serving or possibly stopping; do not start another instance. */
  | { state: 'kept'; reason: string; mayBeStopping?: true }
  | { state: 'terminals-running'; liveSessions: number | null; liveRelays?: number | null }

type RestartCounts = Pick<
  ReturnType<typeof updateTerminalCounts>,
  'recountCensus' | 'releaseIncumbentAdmission'
> & {
  /** Other live work on the fenced recount that keeps the server serving, as the kept reason. */
  refuseOtherWork?: (census: OrcadTerminalCensus) => string | null
}

/** Stops the active orcad only if a fenced recount proves zero terminals. */
export async function stopIdleOrcadForRestart(
  slot: OrcadSlotOptions,
  counts: RestartCounts
): Promise<OrcadIdleRestartStop> {
  return await withOrcadActivationLock(
    slot,
    (lock) => recountThenStop(slot, lock, counts),
    (): OrcadIdleRestartStop => {
      const translate = stopTranslate()
      return {
        state: 'kept',
        reason: translate(
          'settings.recoverServer.errors.busy',
          'An update, rollback or recovery holds this host; try again when it finishes.'
        )
      }
    }
  )
}

/** Only the host lock holder may close/reopen admission, preserving other runs' fences. */
async function recountThenStop(
  slot: OrcadSlotOptions,
  lock: OrcadActivationLockControl,
  counts: RestartCounts
): Promise<OrcadIdleRestartStop> {
  // Check the slot under the lock before asking that same runtime for a fence.
  const active = (await readOrcadActivationRecord(slot)).active
  if (!active) {
    const translate = stopTranslate()
    return {
      state: 'kept',
      reason: translate(
        'settings.recoverServer.errors.noActivatedServer',
        'This host has no activated Quibo server.'
      )
    }
  }
  const target = await readRemoteOrcadManagedStopTarget(slot, active)
  if (target.state === 'refused') {
    return { state: 'kept', reason: target.reason }
  }
  const transactionId = randomUUID()
  const fenced = await runFencedStop({
    ...counts,
    admissionFenceId: target.fencedManagedStop ? transactionId : undefined,
    now: Date.now,
    refuse: (census): OrcadIdleRestartStop | null => {
      if (census.liveSessions !== 0) {
        return {
          state: 'terminals-running',
          liveSessions: census.liveSessions,
          liveRelays: census.liveRelays
        }
      }
      const translate = stopTranslate()
      const otherWork =
        counts.refuseOtherWork?.(census) ??
        ((census.chatSessions ?? 0) > 0
          ? translate(
              'settings.recoverServer.errors.chatsRunning',
              'Chats are running on this server. Close them before restarting it.'
            )
          : target.fencedManagedStop && census.chatSessions !== 0
            ? translate(
                'settings.recoverServer.errors.unverifiedRunningChats',
                'Quibo could not verify that the server has no running chats. Retry when the host answers.'
              )
            : null)
      return otherWork === null ? null : { state: 'kept', reason: otherWork }
    },
    stale: (): OrcadIdleRestartStop => staleCountResult(),
    stop: (stillFenced, deadline) =>
      stopRetiringIdleDaemon(
        slot,
        lock,
        createOrcadManagedStopRequest(target.context, transactionId, deadline),
        stillFenced
      ),
    // Woken servers start with admission open; only unsent stops need reopening.
    stopMayHaveBeenSent: (outcome) =>
      outcome.state === 'retired' ||
      outcome.state === 'daemon-kept' ||
      (outcome.state === 'kept' && outcome.mayBeStopping === true)
  })
  return 'refused' in fenced ? fenced.refused : fenced.stopped
}

function staleCountResult(): OrcadIdleRestartStop {
  const translate = stopTranslate()
  return {
    state: 'kept',
    reason: translate(
      'settings.recoverServer.errors.terminalCountStale',
      'The terminal count went stale before the stop. Restart again.'
    )
  }
}

async function stopRetiringIdleDaemon(
  slot: OrcadSlotOptions,
  lock: OrcadActivationLockControl,
  request: ReturnType<typeof createOrcadManagedStopRequest>,
  stillFenced: () => boolean
): Promise<OrcadIdleRestartStop> {
  const barrier = await stopIncumbentBehindTerminalBarrier(slot, request, stillFenced)
  switch (barrier.state) {
    case 'retired':
      return { state: 'retired', version: request.version }
    case 'unproven': {
      const translate = stopTranslate()
      return {
        state: 'daemon-kept',
        version: request.version,
        reason: translate(
          'settings.recoverServer.errors.daemonKeptRunning',
          'This host’s Quibo server restarted, but its terminal daemon kept running because a terminal was open at the stop, so terminals may still lack local network access.'
        )
      }
    }
    case 'unsettled':
      // Recovery must retain the fence while orcad may still be stopping.
      lock.retain()
      return { state: 'kept', reason: barrier.reason, mayBeStopping: true }
    case 'withdrawn':
      return { state: 'kept', reason: barrier.reason }
  }
}
