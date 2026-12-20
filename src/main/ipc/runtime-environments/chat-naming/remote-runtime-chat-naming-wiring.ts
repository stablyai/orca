/** Desktop state a paired remote host is given: the Antigravity chat naming switch, on connect and on change. */
import {
  getPreferredPairedRuntimeConnection,
  isListedRemoteServer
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
  serializeRemoteRuntimeHostChatNamingPushState,
  type RemoteRuntimeHostCapabilityVerdict
} from './remote-runtime-host-chat-naming-push'

// A hung call must not hold that host's push queue.
const CHAT_NAMING_PUSH_TIMEOUT_MS = 15_000

function capabilitiesOf(result: unknown): readonly string[] | null {
  if (typeof result !== 'object' || result === null || !('capabilities' in result)) {
    return null
  }
  const { capabilities } = result
  return Array.isArray(capabilities)
    ? capabilities.filter((entry): entry is string => typeof entry === 'string')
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

let stopPrevious: (() => void) | null = null

export function registerRemoteRuntimeChatNamingPush(args: {
  store: Pick<
    Store,
    'getSettings' | 'onSettingsChanged' | 'updateSettings' | 'updateSettingsAndFlush'
  >
  getUserDataPath: () => string
}): void {
  stopPrevious?.()
  const state = createRemoteRuntimeHostChatNamingPushState(
    args.store.getSettings().remoteHostChatNamingPushState ?? {},
    () => {
      try {
        args.store.updateSettings?.({
          remoteHostChatNamingPushState: serializeRemoteRuntimeHostChatNamingPushState(state)
        })
      } catch (error) {
        console.warn('[remote-hosts] Could not save chat naming push state:', error)
      }
    }
  )
  // Awaited before the update RPC: a crash after the host applies must not lose the intent.
  state.persist = async () => {
    const persisted = serializeRemoteRuntimeHostChatNamingPushState(state)
    if (typeof args.store.updateSettingsAndFlush === 'function') {
      await args.store.updateSettingsAndFlush({ remoteHostChatNamingPushState: persisted })
    } else {
      args.store.updateSettings?.({ remoteHostChatNamingPushState: persisted })
    }
  }
  const pushTo = (environmentId: string): void => {
    const call = (method: string, params: unknown) =>
      callRuntimeEnvironment(
        args.getUserDataPath(),
        environmentId,
        method,
        params,
        CHAT_NAMING_PUSH_TIMEOUT_MS
      )
    void pushRemoteRuntimeHostChatNaming(
      {
        environmentId,
        call,
        readHostNaming: () => readHostNaming(call),
        hostSupports: (capability) => remoteRuntimeHostSupports(capability, call)
      },
      () => ({
        antigravityChatNaming: args.store.getSettings().antigravityChatNaming === true
      }),
      undefined,
      state
    )
  }
  const pushToReadyListed = async (): Promise<void> => {
    const environments = await listEnvironments(args.getUserDataPath()).catch(() => [])
    for (const environment of environments) {
      if (!isListedRemoteServer(environment)) {
        continue
      }
      let ready = false
      try {
        ready = isRemoteRuntimeConnectionReady(
          environment.id,
          getPreferredPairedRuntimeConnection(environment)
        )
      } catch {
        continue
      }
      if (ready) {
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
    offSettings()
    offReady()
  }
}
