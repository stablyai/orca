/** Desktop state a paired remote host is given: the Antigravity chat naming switch, on connect and on change. */
import { ipcMain } from 'electron'
import { createRegisteredChatNamingPushState } from './remote-runtime-chat-naming-registration-state'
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
  pushRemoteRuntimeHostChatNaming,
  reconcileRemoteRuntimeHostChatNamingPush,
  serializeRemoteRuntimeHostChatNamingPushState,
  type RemoteRuntimeHostCapabilityVerdict,
  type RemoteRuntimeHostChatNamingPushState
} from './remote-runtime-host-chat-naming-push'
import { withChatNamingCallDeadline } from './remote-runtime-chat-naming-call-deadline'
import {
  createRecoveredPausePublisher,
  type RecoveredPausePublisher
} from './remote-runtime-chat-naming-recovered-pause'

export { withChatNamingCallDeadline } from './remote-runtime-chat-naming-call-deadline'
export { createRecoveredPausePublisher } from './remote-runtime-chat-naming-recovered-pause'
export type { RecoveredPausePublisher } from './remote-runtime-chat-naming-recovered-pause'

// A hung call must not hold that host's push queue; the deadline covers admission,
// preparation and the send, which keeps its own timeout of the same length.
const CHAT_NAMING_PUSH_TIMEOUT_MS = 15_000

/** The pairing revision a push is bound to, matching the transport revision guard. */
function pairingRevisionOf(environment: KnownRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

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

/** The host's reported switch, read so a per-host edit already made is seen before pushing. */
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
  store: Pick<ChatNamingPushStore, 'updateSettingsAndFlush'>,
  state: RemoteRuntimeHostChatNamingPushState,
  options: { isCurrent?: () => boolean } = {}
): NonNullable<RemoteRuntimeHostChatNamingPushState['persist']> {
  return async (next) => {
    if (typeof store.updateSettingsAndFlush !== 'function') {
      throw new Error('This device cannot durably save chat naming push state.')
    }
    const persisted = serializeRemoteRuntimeHostChatNamingPushState(state)
    const captured = JSON.stringify(persisted)
    await store.updateSettingsAndFlush(
      { remoteHostChatNamingPushState: next ?? persisted },
      {
        notifyListeners: true,
        rejectIfSkipped: true,
        shouldUpdate: () =>
          (options.isCurrent?.() ?? true) &&
          JSON.stringify(serializeRemoteRuntimeHostChatNamingPushState(state)) === captured
      }
    )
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

/**
 * Pairing revision of a listed, ready server evaluated when the environment resolves;
 * undefined when it is unlisted, no longer ready, or cannot be resolved. Push triggers
 * and resync capture it here so their whole RPC sequence fences to that one pairing.
 */
export async function listedReadyPairingRevision(
  environmentId: string,
  resolve: (environmentId: string) => Promise<KnownRuntimeEnvironment>,
  isReady: (environment: KnownRuntimeEnvironment) => boolean
): Promise<number | undefined> {
  return resolve(environmentId)
    .then((environment) =>
      environment.id === environmentId && isListedRemoteServer(environment) && isReady(environment)
        ? pairingRevisionOf(environment)
        : undefined
    )
    .catch(() => undefined)
}

let stopPrevious: (() => void) | null = null
let recoveredPublishGeneration = 0

export function registerRemoteRuntimeChatNamingPush(args: RegisterChatNamingPushArgs): void {
  stopPrevious?.()
  const generation = ++recoveredPublishGeneration
  const isCurrent = (): boolean => generation === recoveredPublishGeneration
  const state = createRegisteredChatNamingPushState(args.store, isCurrent)
  // Awaited around the update RPC: a crash after the host applies must not lose the intent,
  // and a confirmed snapshot counts as synced only once this flush has landed.
  const flushState = createChatNamingPushPersist(args.store, state, {
    isCurrent: () => generation === recoveredPublishGeneration
  })
  let recoveredPublisher: RecoveredPausePublisher | null = null
  state.persist = async (next) => {
    await flushState(next)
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
        if (!isCurrent()) {
          return
        }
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
  const depsFor = (environmentId: string, pairingRevision: number) => {
    // Every RPC is fenced to the pairing captured for this push: a re-pair after the
    // final read refuses the write instead of delivering it to the replacement host.
    const call = (method: string, params: unknown) =>
      withChatNamingCallDeadline(
        (signal) =>
          callRuntimeEnvironment(
            args.getUserDataPath(),
            environmentId,
            method,
            params,
            CHAT_NAMING_PUSH_TIMEOUT_MS,
            pairingRevision,
            undefined,
            { signal }
          ),
        CHAT_NAMING_PUSH_TIMEOUT_MS
      )
    return {
      push: {
        environmentId,
        pairingRevision,
        isReadyPairing: async () => {
          const live = await listedReadyPairingRevision(
            environmentId,
            (id) => resolveEnvironment(args.getUserDataPath(), id),
            isReadyListedEnvironment
          )
          return isCurrent() && live !== undefined && live === pairingRevision
        },
        call,
        readHostNaming: () => readHostNaming(call),
        hostSupports: (capability: string) => remoteRuntimeHostSupports(capability, call)
      },
      readNaming: () => ({
        antigravityChatNaming: args.store.getSettings().antigravityChatNaming === true
      })
    }
  }
  const pushTo = (environmentId: string, pairingRevision: number): void => {
    if (!isCurrent()) {
      return
    }
    const { push, readNaming } = depsFor(environmentId, pairingRevision)
    void pushRemoteRuntimeHostChatNaming(push, readNaming, undefined, state)
  }
  ipcMain.removeHandler('runtimeEnvironments:reconcileChatNamingPush')
  ipcMain.handle(
    'runtimeEnvironments:reconcileChatNamingPush',
    async (_event, request: { environmentId: string; pairingRevision: number }) => {
      const { push, readNaming } = depsFor(request.environmentId, request.pairingRevision)
      await reconcileRemoteRuntimeHostChatNamingPush(push, readNaming, state)
    }
  )
  const pushToReadyListed = async (): Promise<void> => {
    const environments = await listEnvironments(args.getUserDataPath()).catch(() => [])
    for (const environment of environments) {
      if (isListedRemoteServer(environment) && isReadyListedEnvironment(environment)) {
        pushTo(environment.id, pairingRevisionOf(environment))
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
    void listedReadyPairingRevision(
      environmentId,
      (id) => resolveEnvironment(args.getUserDataPath(), id),
      isReadyListedEnvironment
    ).then((pairingRevision) => {
      if (pairingRevision !== undefined) {
        pushTo(environmentId, pairingRevision)
      }
    })
  })
  void pushToReadyListed()
  stopPrevious = () => {
    recoveredPublisher?.cancel()
    offSettings()
    offReady()
  }
}
