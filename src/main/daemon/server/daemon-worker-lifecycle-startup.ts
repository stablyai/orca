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
  phase:
    | 'preparing'
    | 'ready'
    | 'staging'
    | 'started'
    | 'authenticating'
    | 'authenticated'
    | 'activating'
    | 'active'
    | 'closed'
  session?: Session
  broker?: Broker
  brokerPending?: Promise<Broker>
  subprocess?: SubprocessHandle
  startup?: OwnedStartupCommand
  startupPending?: Promise<void>
  cleanupPending?: Promise<boolean>
  stagingCleanupUnknown?: boolean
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
    entry.stagingCleanupUnknown = true
    reportCleanupUnknown(entry, log)
  }
}

export function cleanupWorkerLifecycleStartup(
  entry: WorkerLifecycleEntry,
  log: Log
): Promise<boolean> {
  entry.cleanupPending ??= (async () => {
    await entry.startupPending?.catch(() => {})
    let result: Awaited<ReturnType<OwnedStartupCommand['cleanup']>> = 'unknown'
    try {
      result =
        (await entry.startup?.cleanup()) ?? (entry.stagingCleanupUnknown ? 'unknown' : 'missing')
    } catch {}
    entry.startup = undefined
    if (result === 'unknown') {
      reportCleanupUnknown(entry, log)
    }
    return result !== 'unknown'
  })()
  return entry.cleanupPending
}

export function workerLifecycleEntryIdentity(entry: WorkerLifecycleEntry) {
  if (!entry.session) {
    throw new Error('worker_lifecycle_unavailable')
  }
  return {
    launchId: entry.plan.launchId,
    sessionId: entry.sessionId,
    incarnationId: entry.session.incarnationId
  }
}

export async function authenticateWorkerLifecycleStartup(
  entry: WorkerLifecycleEntry,
  current: () => boolean,
  log: Log,
  publish: () => void
): Promise<void> {
  const session = entry.session
  const incarnationId = session?.incarnationId
  if (!session || entry.phase !== 'started' || !current()) {
    throw unavailable()
  }
  entry.phase = 'authenticating'
  if (
    !(await cleanupWorkerLifecycleStartup(entry, log)) ||
    !current() ||
    entry.abort.signal.aborted ||
    entry.phase !== 'authenticating' ||
    entry.session !== session ||
    session.incarnationId !== incarnationId
  ) {
    throw unavailable()
  }
  entry.phase = 'authenticated'
  publish()
}

export function deliverWorkerLifecycleStart(
  entry: WorkerLifecycleEntry,
  control: Extract<WorkerLifecyclePtyControl, { action: 'start' }>,
  current: () => boolean,
  log: Log
): Promise<void> {
  const session = entry.session
  const subprocess = entry.subprocess
  const broker = entry.broker
  const masterFd = session?.getMasterFd()
  if (
    entry.phase !== 'ready' ||
    session?.shellState !== 'ready' ||
    masterFd == null ||
    !subprocess?.shellPath ||
    !broker
  ) {
    throw unavailable()
  }
  const shellPath = subprocess.shellPath
  const isCurrent = () =>
    current() &&
    !entry.abort.signal.aborted &&
    entry.phase === 'staging' &&
    entry.session === session &&
    entry.subprocess === subprocess &&
    entry.broker === broker &&
    session.incarnationId === control.incarnationId &&
    session.getMasterFd() === masterFd
  entry.phase = 'staging'
  entry.startupPending = Promise.resolve().then(async () => {
    try {
      entry.startup = await stageOwnedStartupCommand({
        command: control.command,
        shellPath,
        directory: dirname(broker.socketPath),
        isCurrent
      })
    } catch (error) {
      reportWorkerLifecycleStagingFailure(entry, error, log)
      throw error
    }
    if (!isCurrent()) {
      throw unavailable()
    }
    entry.phase = 'started'
    session.writeStartupCommand(entry.startup.submission)
    if (
      !current() ||
      entry.phase !== 'started' ||
      session.incarnationId !== control.incarnationId ||
      session.getMasterFd() !== masterFd
    ) {
      throw unavailable()
    }
  })
  return entry.startupPending
}

export async function finishWorkerLifecycleCleanup(
  entry: WorkerLifecycleEntry,
  log: Log
): Promise<void> {
  const startup = cleanupWorkerLifecycleStartup(entry, log)
  const brokerStopped = entry.brokerPending?.then(
    (broker) => broker.stopped,
    () => false
  )
  const results = await Promise.all([startup, brokerStopped]).catch(() => [false])
  if (results.some((result) => result === false)) {
    reportCleanupUnknown(entry, log)
  }
}

export async function drainWorkerLifecycleCleanup(
  pending: Map<WorkerLifecycleEntry, Promise<void>>,
  log: Log
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all(pending.values()),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          for (const entry of pending.keys()) {
            reportCleanupUnknown(entry, log)
          }
          resolve()
        }, 4_000)
        timer.unref()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
