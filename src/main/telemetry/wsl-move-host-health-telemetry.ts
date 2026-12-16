/**
 * Host health after a WSL move: whether a moved distro's host connects or fails within a week of
 * the move. Rides the host status changes Orca already publishes (no polling, no extra connect),
 * and reads the move journal only when a distro's host turns ready or failed.
 */
import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { WslHostStatus } from '../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../shared/wsl-move/wsl-move-cutover'
import { listWslMoveCutoverChain } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import {
  getWslHostService,
  onWslHostStatusesChanged
} from '../wsl/host-lifecycle/wsl-host-service-instance'
import type { WSL_MOVE_AGE_BUCKETS } from '../../shared/telemetry/schemas/telemetry-wsl-move-event-schemas'
import { isTelemetryEnabled, track } from './client'

type Props = EventProps<'wsl_move_host_health'>

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/** Time since a move started, bucketed; a clock moved back reads as just now. */
export function wslMoveAgeBucket(ageMs: number): (typeof WSL_MOVE_AGE_BUCKETS)[number] {
  if (!(ageMs >= HOUR_MS)) {
    return 'lt_1h'
  }
  if (ageMs < DAY_MS) {
    return '1h_24h'
  }
  if (ageMs < 7 * DAY_MS) {
    return '1d_7d'
  }
  return ageMs < 30 * DAY_MS ? '7d_30d' : 'gte_30d'
}

export type WslMovedHostHealthDeps = {
  statuses: () => readonly Pick<WslHostStatus, 'distro' | 'state'>[]
  /** The distro's newest committed move; undefined when it has none. */
  latestMove: (
    distro: string
  ) => Pick<WslMoveCutover, 'migrationId' | 'startedAt' | 'initiator'> | undefined
  now: () => number
  enabled: () => boolean
  track: (props: Props) => void
}

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

/** Returns the status-change listener: at most one row of each outcome per move per run. */
export function createWslMovedHostHealthObserver(deps: WslMovedHostHealthDeps): () => void {
  const lastState = new Map<string, WslHostStatus['state']>()
  const reported = new Set<string>()
  return () => {
    if (!deps.enabled()) {
      return
    }
    for (const { distro, state } of deps.statuses()) {
      const key = wslMoveJournalKey(distro)
      const previous = lastState.get(key)
      lastState.set(key, state)
      // Only a change into ready or failed reads the journal, so repeats cost nothing.
      if (previous === state || (state !== 'ready' && state !== 'failed')) {
        continue
      }
      const move = deps.latestMove(distro)
      const outcome = state === 'ready' ? 'connected' : 'failed'
      if (!move || reported.has(`${move.migrationId}:${outcome}`)) {
        continue
      }
      const bucket = wslMoveAgeBucket(deps.now() - Date.parse(move.startedAt))
      // Watched for a week after the move; an older move's host says nothing about moving.
      if (bucket !== 'lt_1h' && bucket !== '1h_24h' && bucket !== '1d_7d') {
        continue
      }
      reported.add(`${move.migrationId}:${outcome}`)
      deps.track({ outcome, since_move_bucket: bucket, initiator: move.initiator ?? 'unknown' })
    }
  }
}

function latestCommittedWslMove(userDataPath: string, distro: string): WslMoveCutover | undefined {
  try {
    return listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).findLast(
      (cutover) => WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM
    )
  } catch {
    // An unreadable journal proves no move; telemetry never surfaces it.
    return undefined
  }
}

/** Once per run, beside the move orchestrator; hosts already failed or ready count at once. */
export function followWslMovedHostHealth(userDataPath: string): () => void {
  const observe = createWslMovedHostHealthObserver({
    statuses: () => getWslHostService()?.getStatuses() ?? [],
    latestMove: (distro) => latestCommittedWslMove(userDataPath, distro),
    now: Date.now,
    enabled: isTelemetryEnabled,
    track: (props) => {
      try {
        track('wsl_move_host_health', props)
      } catch {
        // Telemetry never costs a host.
      }
    }
  })
  const stop = onWslHostStatusesChanged(observe)
  observe()
  return stop
}
