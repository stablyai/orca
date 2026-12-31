import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginWorkerPanelPost } from '../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { startPluginWorker } from '../parent-process/plugin-host-process'
import type {
  PluginWorkerHandle,
  PluginWorkerHostCallExecutor,
  PluginWorkerLogSink
} from '../parent-process/plugin-host-process-types'
import type { PluginWorkerSlotLease, PluginWorkerSlotPool } from './plugin-worker-slot-pool'

export type PluginWorkerSpawnSpec = {
  pluginKey: string
  rootDir: string
  mainEntry: string
  manifestRevision?: string
  /** Tree identity the user approved, so changed bytes count as a new revision. */
  reviewedContentHash?: string | null
  /** Dev tree hash; reviewed content is null for dev trees, so code edits need their own revision. */
  devRevision?: string | null
  grantedCapabilities: readonly PluginCapabilityKind[]
  /** A development plugin: `host.has` also answers for proposed methods. */
  allowProposed?: true
  /** Not reaped when idle: Orca waits on it (hooks), so a cold start must not be on that path. */
  keepWarm?: true
  /** Keeps a chat app connected: always restarted, never beside its predecessor, closed gently. */
  holdsConnection?: true
}

/** A requested worker and the checks every spawn of it, including crash restarts, must pass. */
export type PluginWorkerAdmission = {
  spec: PluginWorkerSpawnSpec
  assertApproved: () => void
  verifyBeforeSpawn?: () => Promise<void>
  /** Runs before a connection holder counts as running; throws when Orca refuses it. */
  checkReady?: (handle: PluginWorkerHandle) => void
}

export type PluginWorkerFactory = (options: {
  pluginId: string
  rootDir: string
  mainEntry: string
  entryPath: string
  grantedCapabilities: readonly PluginCapabilityKind[]
  allowProposed?: boolean
  holdsConnection?: boolean
  executeHostCall: PluginWorkerHostCallExecutor
  onPanelPost?: (post: PluginWorkerPanelPost) => void
  log: PluginWorkerLogSink
  signal: AbortSignal
}) => Promise<PluginWorkerHandle>

export type StartedPluginWorker = {
  spec: PluginWorkerSpawnSpec
  generation: number
  handle: PluginWorkerHandle
  lease: PluginWorkerSlotLease
  completeStart(): { exited: boolean; code: number | null }
}

export async function startPluginWorkerAttempt(options: {
  spec: PluginWorkerSpawnSpec
  generation: number
  signal: AbortSignal
  slots: PluginWorkerSlotPool
  entryPath: string
  factory?: PluginWorkerFactory
  executeHostCall: PluginWorkerHostCallExecutor
  onPanelPost?: (post: PluginWorkerPanelPost) => void
  log: PluginWorkerLogSink
  assertActive: () => void
  verifyBeforeSpawn?: () => Promise<void>
  checkReady?: (handle: PluginWorkerHandle) => void
  close: (handle: PluginWorkerHandle) => Promise<void>
  onExit: (worker: StartedPluginWorker, code: number | null) => void
}): Promise<StartedPluginWorker> {
  const lease = await options.slots.acquire(options.signal)
  let handle: PluginWorkerHandle | null = null
  let retained = false
  try {
    options.assertActive()
    if (options.verifyBeforeSpawn) {
      await untilAborted(options.verifyBeforeSpawn(), options.signal)
      options.assertActive()
    }
    const factory = options.factory ?? startPluginWorker
    handle = await factory({
      pluginId: options.spec.pluginKey,
      rootDir: options.spec.rootDir,
      mainEntry: options.spec.mainEntry,
      entryPath: options.entryPath,
      grantedCapabilities: options.spec.grantedCapabilities,
      allowProposed: options.spec.allowProposed === true,
      holdsConnection: options.spec.holdsConnection === true,
      executeHostCall: options.executeHostCall,
      onPanelPost: options.onPanelPost,
      log: options.log,
      signal: options.signal
    })
    options.assertActive()
    options.checkReady?.(handle)
    let startCompleted = false
    let earlyExit = false
    let earlyExitCode: number | null = null
    const worker: StartedPluginWorker = {
      spec: options.spec,
      generation: options.generation,
      handle,
      lease,
      completeStart: () => {
        startCompleted = true
        return { exited: earlyExit, code: earlyExitCode }
      }
    }
    handle.onExit((code) => {
      if (!startCompleted) {
        earlyExit = true
        earlyExitCode = code
        return
      }
      options.onExit(worker, code)
    })
    retained = true
    return worker
  } catch (error) {
    if (handle) {
      await options.close(handle)
    }
    throw error
  } finally {
    if (!retained) {
      lease.release()
    }
  }
}

// Why: deactivation awaits the activation, so it must not also wait out a slow tree hash.
function untilAborted(task: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(new Error('plugin worker activation was cancelled'))
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}
