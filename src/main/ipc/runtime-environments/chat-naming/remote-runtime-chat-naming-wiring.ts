/** Desktop state a paired remote host is given: the Antigravity chat naming switch, on connect and on change. */
import { ipcMain } from 'electron'
import {
  getPreferredPairedRuntimeConnection,
  isListedRemoteServer,
  type KnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { readHostOwnedSetting } from '../../../../shared/settings/host-owned-settings'
import type { Store } from '../../../persistence/loading-store/store'
import { onRemoteRuntimeConnectionReady } from '../connections/runtime-environment-connection-ready'
import { isRemoteRuntimeConnectionReady } from '../connections/runtime-environment-request-connections'
import { callRuntimeEnvironment } from '../requests/runtime-environment-transport-routing'
import {
  createRemoteRuntimeHostChatNamingPushState,
  pushRemoteRuntimeHostChatNaming,
  reconcileRemoteRuntimeHostChatNamingPush,
  serializeRemoteRuntimeHostChatNamingPushState,
  type RemoteRuntimeHostCapabilityVerdict,
  type RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-push'

// A hung call must not hold that host's push queue.
const CHAT_NAMING_PUSH_TIMEOUT_MS = 15_000

const STARTUP_PUBLISH_RETRY_DELAYS_MS = [5_000, 30_000] as const

function capabilitiesOf(result: unknown): readonly string[] | null {
  return isRecord(result) && 'capabilities' in result && Array.isArray(result.capabilities)
    ? result.capabilities.filter((entry): entry is string => typeof entry === 'string')
    : null
}

/** Probe failure is unknown, never proof of an older host. */
async function remoteRuntimeHostSupports(
  capability: string,
  call: (method: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
): Promise<RemoteRuntimeHostCapabilityVerdict> {
  try {
    const response = await call('status.get', undefined)
    if (!response.ok) {
      return 'unknown'
    }
    const capabilities = capabilitiesOf(response.result)
    if (!capabilities) {
      return 'unknown'
    }
    return capabilities.includes(capability) ? 'supported' : 'unsupported'
  } catch {
    return 'unknown'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The host's reported switch, so a per-host edit is never overwritten blindly. */
export async function readHostNaming(
  call: (method: string, params: unknown) => Promise<RuntimeRpcResponse<unknown>>
): Promise<boolean | undefined> {
  const response = await call('settings.get', undefined)
  if (!response.ok) {
    throw new Error(response.error.message)
  }
  if (!isRecord(response.result) || !isRecord(response.result.settings)) {
    // An unreadable reply proves nothing about the host; fail so the push retries visibly.
    throw new Error('The host returned an unreadable settings reply.')
  }
  return readHostOwnedSetting(response.result.settings, 'antigravityChatNaming')
}

type ChatNamingPushStore = Pick<
  Store,
  'getSettings' | 'onSettingsChanged' | 'updateSettings' | 'updateSettingsAndFlush'
>

type RegisterChatNamingPushArgs = { store: ChatNamingPushStore; getUserDataPath: () => string }

/**
 * Durable flush of the push state. No scheduled-write fallback: without a flush the push aborts.
 * The write is conditional on the captured state still being current when the store applies it,
 * so an in-flight flush superseded by a newer write is skipped instead of overwriting it.
 */
export function createChatNamingPushPersist(
  store: Pick<ChatNamingPushStore, 'updateSettingsAndFlush' | 'getSettings'>,
  state: RemoteRuntimeHostChatNamingPushState,
  options: { isCurrent?: () => boolean } = {}
): () => Promise<void> {
  return async () => {
    if (typeof store.updateSettingsAndFlush !== 'function') {
      throw new Error('This device cannot durably save chat naming push state.')
    }
    const persisted = serializeRemoteRuntimeHostChatNamingPushState(state)
    const captured = JSON.stringify(persisted)
    await store.updateSettingsAndFlush(
      { remoteHostChatNamingPushState: persisted },
      {
        notifyListeners: true,
        shouldUpdate: () =>
          (options.isCurrent?.() ?? true) &&
          JSON.stringify(serializeRemoteRuntimeHostChatNamingPushState(state)) === captured
      }
    )
    // A skipped conditional write resolves like success; only the landed state proves durability.
    const applied = store.getSettings().remoteHostChatNamingPushState
    if (JSON.stringify(applied ?? {}) !== captured) {
      throw new Error('Chat naming push state was superseded before it could be saved.')
    }
  }
}

function isReadyListedEnvironment(environment: KnownRuntimeEnvironment): boolean {
  try {
    return isRemoteRuntimeConnectionReady(
      environment.id,
      getPreferredPairedRuntimeConnection(environment)
    )
  } catch {
    return false
  }
}

/** The same listed-and-ready gate the push triggers use, applied to one environment id. */
export async function isReadyListedRemoteServer(
  environmentId: string,
  resolve: (environmentId: string) => Promise<KnownRuntimeEnvironment>,
  isReady: (environment: KnownRuntimeEnvironment) => boolean
): Promise<boolean> {
  return resolve(environmentId)
    .then((environment) => isListedRemoteServer(environment) && isReady(environment))
    .catch(() => false)
}

let stopPrevious: (() => void) | null = null
let activeReconcile: ((environmentId: string) => Promise<void>) | null = null
let recoveredPublishGeneration = 0

export type RecoveredPausePublisher = {
  publish: () => void
  /** A flush landed through some other path (push, reconcile, piggyback): stop retrying. */
  markFlushed: () => void
  cancel: () => void
}

/**
 * Serves crash-recovered pause rows synchronously, then flushes them durably with bounded
 * retries. Timers are cancelled on success or replacement, and every attempt revalidates
 * that this publisher is still current and still needed before flushing live state.
 */
export function createRecoveredPausePublisher(args: {
  isCurrent: () => boolean
  persist: () => Promise<void>
  serve: () => void
  warn: (error: unknown) => void
  delaysMs?: readonly number[]
}): RecoveredPausePublisher {
  const delays = args.delaysMs ?? STARTUP_PUBLISH_RETRY_DELAYS_MS
  let pending = true
  let disposed = false
  let timers: ReturnType<typeof setTimeout>[] = []
  const cancelTimers = (): void => {
    timers.forEach(clearTimeout)
    timers = []
  }
  const isStale = (): boolean => disposed || !pending || !args.isCurrent()
  const settle = (): void => {
    pending = false
    cancelTimers()
  }
  const attempt = (index: number): void => {
    if (isStale()) {
      return
    }
    void args
      .persist()
      .then(settle)
      .catch((error) => {
        args.warn(error)
        const delay = isStale() ? undefined : delays[index]
        if (delay !== undefined) {
          timers.push(setTimeout(() => attempt(index + 1), delay))
        }
      })
  }
  return {
    publish: () => {
      args.serve()
      attempt(0)
    },
    markFlushed: settle,
    cancel: () => {
      disposed = true
      cancelTimers()
    }
  }
}

/** User-initiated resync for one host paused by an uncertain push; see the core reconcile doc. */
export async function reconcileRemoteRuntimeChatNamingPush(environmentId: string): Promise<void> {
  if (!activeReconcile) {
    throw new Error('Chat naming push state is not ready yet.')
  }
  await activeReconcile(environmentId)
}

export function registerRemoteRuntimeChatNamingPush(args: RegisterChatNamingPushArgs): void {
  stopPrevious?.()
  const state = createRemoteRuntimeHostChatNamingPushState(
    args.store.getSettings().remoteHostChatNamingPushState ?? {},
    () => {
      try {
        args.store.updateSettings?.(
          {
            remoteHostChatNamingPushState: serializeRemoteRuntimeHostChatNamingPushState(state)
          },
          { notifyListeners: true }
        )
      } catch (error) {
        console.warn('[remote-hosts] Could not save chat naming push state:', error)
      }
    }
  )
  // Awaited around the update RPC: a crash after the host applies must not lose the intent,
  // and a confirmed snapshot counts as synced only once this flush has landed.
  const generation = ++recoveredPublishGeneration
  const flushState = createChatNamingPushPersist(args.store, state, {
    isCurrent: () => generation === recoveredPublishGeneration
  })
  let recoveredPublisher: RecoveredPausePublisher | null = null
  state.persist = async () => {
    await flushState()
    if (generation === recoveredPublishGeneration) {
      recoveredPublisher?.markFlushed()
    }
  }
  // Publish crash-recovered pauses before any settings snapshot can be served: the synchronous
  // update makes the served settings include the promoted rows right away, then the durable
  // flush lands with bounded retries (later persist calls also flush the full current state).
  if (state.promotedUncertainHosts.length > 0) {
    recoveredPublisher = createRecoveredPausePublisher({
      isCurrent: () => generation === recoveredPublishGeneration,
      persist: () => flushState(),
      serve: () => {
        try {
          args.store.updateSettings?.(
            {
              remoteHostChatNamingPushState: serializeRemoteRuntimeHostChatNamingPushState(state)
            },
            { notifyListeners: true }
          )
        } catch (error) {
          console.warn('[remote-hosts] Could not serve recovered chat naming pause state:', error)
        }
      },
      warn: (error) => {
        console.warn('[remote-hosts] Could not publish recovered chat naming pause state:', error)
      }
    })
    recoveredPublisher.publish()
  }
  const depsFor = (environmentId: string) => {
    const call = (method: string, params: unknown) =>
      callRuntimeEnvironment(
        args.getUserDataPath(),
        environmentId,
        method,
        params,
        CHAT_NAMING_PUSH_TIMEOUT_MS
      )
    return {
      push: {
        environmentId,
        call,
        readHostNaming: () => readHostNaming(call),
        hostSupports: (capability: string) => remoteRuntimeHostSupports(capability, call)
      },
      readNaming: () => ({
        antigravityChatNaming: args.store.getSettings().antigravityChatNaming === true
      })
    }
  }
  const pushTo = (environmentId: string): void => {
    const { push, readNaming } = depsFor(environmentId)
    void pushRemoteRuntimeHostChatNaming(push, readNaming, undefined, state)
  }
  activeReconcile = async (environmentId: string) => {
    const { push, readNaming } = depsFor(environmentId)
    await reconcileRemoteRuntimeHostChatNamingPush(push, readNaming, state)
  }
  ipcMain.removeHandler('runtimeEnvironments:reconcileChatNamingPush')
  ipcMain.handle(
    'runtimeEnvironments:reconcileChatNamingPush',
    async (_event, request: { environmentId: string }) => {
      const ready = await isReadyListedRemoteServer(
        request.environmentId,
        (environmentId) => resolveEnvironment(args.getUserDataPath(), environmentId),
        isReadyListedEnvironment
      )
      if (!ready) {
        throw new Error('Select a connected remote host to resync chat naming.')
      }
      await reconcileRemoteRuntimeChatNamingPush(request.environmentId)
    }
  )
  const pushToReadyListed = async (): Promise<void> => {
    const environments = await listEnvironments(args.getUserDataPath()).catch(() => [])
    for (const environment of environments) {
      if (isListedRemoteServer(environment) && isReadyListedEnvironment(environment)) {
        pushTo(environment.id)
      }
    }
  }
  const offSettings =
    args.store.onSettingsChanged?.((updates) => {
      if ('antigravityChatNaming' in updates) {
        void pushToReadyListed()
      }
    }) ?? (() => {})
  const offReady = onRemoteRuntimeConnectionReady((environmentId) => {
    void resolveEnvironment(args.getUserDataPath(), environmentId)
      .then((environment) => {
        if (isListedRemoteServer(environment)) {
          pushTo(environment.id)
        }
      })
      .catch(() => {})
  })
  stopPrevious = () => {
    recoveredPublisher?.cancel()
    offSettings()
    offReady()
  }
}
