import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import type {
  DaemonStartFailureCause,
  DaemonStartStage
} from '#shared/telemetry/schemas/daemon-start-failure'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { classifyError } from '../../telemetry/classify-error'
import { track } from '../../telemetry/client'
import { DaemonEndpointOwnershipError } from '../launch/daemon-endpoint-adoption'
import { DaemonEndpointUnavailableError } from '../launch/daemon-launched-child'
import { DaemonCrashLoopError } from '../launch/daemon-respawn-throttle'
import { DaemonStartError } from '../launch/daemon-start-error'
import { readDaemonConnectionErrorCode } from '../protocol/daemon-connection-error'

let current: { startedAtMs: number; stage: DaemonStartStage; onDemand: boolean } | null = null

export function beginDaemonStart(onDemand: boolean): void {
  current = { startedAtMs: performance.now(), stage: 'prepare', onDemand }
}

export function noteDaemonStartStage(stage: DaemonStartStage): void {
  if (current) {
    current.stage = stage
  }
}

const ERRNO_CAUSES: Record<string, DaemonStartFailureCause> = {
  EACCES: 'permission_denied',
  EPERM: 'permission_denied',
  ENOSPC: 'disk_unwritable',
  EDQUOT: 'disk_unwritable',
  EROFS: 'disk_unwritable',
  EIO: 'disk_unwritable',
  ENOENT: 'path_unusable',
  EEXIST: 'path_unusable',
  ENOTDIR: 'path_unusable'
}

function causeOf(error: unknown): DaemonStartFailureCause {
  // Bounded, because a cause chain can loop.
  for (let depth = 0; depth < 5 && error instanceof Error; depth++) {
    if (error instanceof DaemonStartError) {
      return error.startFailureCause
    }
    if (error instanceof DaemonCrashLoopError) {
      return 'crash_loop'
    }
    if (error instanceof DaemonEndpointUnavailableError) {
      return 'endpoint_taken'
    }
    if (error instanceof DaemonEndpointOwnershipError) {
      return 'endpoint_owner_unclear'
    }
    const connection = readDaemonConnectionErrorCode(error)
    if (connection) {
      return connection === 'connect_timeout' || connection === 'hello_timeout'
        ? 'daemon_silent'
        : 'connection_lost'
    }
    const known = ERRNO_CAUSES[errnoCodeOrUnknown(error)]
    if (known) {
      return known
    }
    error = error instanceof AggregateError ? error.errors[0] : error.cause
  }
  return 'other'
}

export function trackDaemonStartFailed(error: unknown): void {
  const props: EventProps<'daemon_start_failed'> = {
    ...classifyError(error),
    cause: causeOf(error),
    ...(current
      ? {
          stage: current.stage,
          on_demand: current.onDemand,
          duration_ms: Math.round(performance.now() - current.startedAtMs)
        }
      : {})
  }
  track('daemon_start_failed', props)
}
