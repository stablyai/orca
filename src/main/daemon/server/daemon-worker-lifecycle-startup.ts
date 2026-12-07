import type { Socket } from 'node:net'
import { dirname } from 'node:path'
import {
  stageOwnedStartupCommand,
  OwnedStartupStagingError,
  type OwnedStartupCommand
} from '../../../shared/shell/launch/startup-command-owned-staging'
import type {
  startWorkerLifecycleBroker,
  WorkerLifecycleNativeResult
} from '../../pty/worker-lifecycle/native-worker-lifecycle-broker'
import type {
  WorkerLifecyclePtyPlan,
  WorkerLifecyclePtyControl
} from '../../pty/worker-lifecycle/worker-lifecycle-pty-contract'
import type { Session } from '../sessions/session'
import type { SubprocessHandle } from '../sessions/session-subprocess-handle'
import type { ConnectedDaemonClient } from './daemon-client-connections'
import type { DaemonFileLog } from '../observability/daemon-file-log'

type Broker = Awaited<ReturnType<typeof startWorkerLifecycleBroker>>
export type WorkerLifecycleEntry = {
  plan: WorkerLifecyclePtyPlan
  sessionId: string
  client: ConnectedDaemonClient
  control: Socket
  stream: Socket
  abort: AbortController
  phase: 'preparing' | 'ready' | 'started' | 'authenticated' | 'activating' | 'active' | 'closed'
  session?: Session
  broker?: Broker
  subprocess?: SubprocessHandle
  startup?: OwnedStartupCommand
  pending?: {
    id: string
    resolve(result: WorkerLifecycleNativeResult): void
    reject(error: Error): void
  }
}

const unavailable = (): Error => new Error('worker_lifecycle_unavailable')
type Log = Pick<DaemonFileLog, 'log'> | undefined

function reportCleanupUnknown(entry: WorkerLifecycleEntry, log: Log): void {
  try {
    log?.log('worker-lifecycle-startup-cleanup-unknown', {
      sessionId: entry.sessionId,
      incarnationId: entry.session?.incarnationId
    })
  } catch {}
}

export function reportWorkerLifecycleStagingFailure(
  entry: WorkerLifecycleEntry,
  error: unknown,
  log: Log
): void {
  if (error instanceof OwnedStartupStagingError && error.cleanupStatus === 'unknown') {
    reportCleanupUnknown(entry, log)
  }
}

export function cleanupWorkerLifecycleStartup(entry: WorkerLifecycleEntry, log: Log): boolean {
  const result = entry.startup?.cleanup()
  entry.startup = undefined
  if (result === 'unknown') {
    reportCleanupUnknown(entry, log)
  }
  return result !== 'unknown'
}

export function deliverWorkerLifecycleStart(
  entry: WorkerLifecycleEntry,
  control: Extract<WorkerLifecyclePtyControl, { action: 'start' }>,
  current: () => boolean,
  log: Log
): void {
  if (
    entry.phase !== 'ready' ||
    entry.session?.shellState !== 'ready' ||
    !entry.subprocess?.shellPath ||
    !entry.broker
  ) {
    throw unavailable()
  }
  entry.startup = stageOwnedStartupCommand({
    command: control.command,
    shellPath: entry.subprocess.shellPath,
    directory: dirname(entry.broker.socketPath)
  })
  if (
    !current() ||
    entry.phase !== 'ready' ||
    entry.session.incarnationId !== control.incarnationId
  ) {
    cleanupWorkerLifecycleStartup(entry, log)
    throw unavailable()
  }
  entry.phase = 'started'
  entry.session.writeStartupCommand(entry.startup.submission)
  if (!current() || entry.phase !== 'started') {
    throw unavailable()
  }
}
