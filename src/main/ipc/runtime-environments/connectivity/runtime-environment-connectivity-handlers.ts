import { probeBootstrapPairing } from '../../../runtime/environments/pairing/bootstrap-pairing-resolve'
import { registerLazyRuntimeEnvironmentHandlers } from '../lazy-runtime-environment-handlers'
import { noteWslHostWorktreeListing } from '../../../host-repo-catalog-snapshot/wsl-host-worktree-listing-observer'
import { recordHostRepoCatalogAnswer } from '../../../host-repo-catalog-snapshot/host-repo-catalog-snapshot-recorder'
import { getRuntimeEnvironmentRegistryRoot } from '../../../runtime/environments/catalog/runtime-environment-registry-root'
import { invalidateRuntimeEnvironmentTransport } from '../../../runtime/environments/saved-runtime-environments'
import { registerRuntimeEnvironmentPortForwardHandlers } from '../port-forwarding/runtime-environment-port-forward-handlers'
import {
  connectRelayedWslHost,
  relayedWslHostCall
} from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { listRelayedWslHosts } from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-list'
import { onRelayedWslHostListStale } from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-connection'
import { RELAYED_WSL_HOST_LIST_STALE_CHANNEL } from '#shared/remote-runtime/relay/relayed-wsl-host-list-channel'
import { withTestRelayReach } from '#shared/remote-runtime/pairing/runtime-relay-endpoint'
import { clearRelayDialHolds } from '../../../runtime/environments/connections/runtime-environment-relay-link'
import type { IpcHandleRegistrar, IpcHandleListener } from '../../lazy-ipc-group'
import { broadcastToAllWindows } from '../../../host/full-window-broadcast-port'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '#shared/remote-runtime/pairing/paired-teammate-views'
import { onTeamSharingSwitched, teamSharingOn } from '../../../bots/team-share/team-sharing-switch'
import {
  callFromWindow,
  type RecordRuntimeEnvironmentAnswer,
  type WindowCallArgs
} from '../../../runtime/environments/connectivity/runtime-environment-window-call'
import { manuallyDisconnectedResponse } from '../../../runtime/environments/requests/runtime-environment-call-failure'
import { desktopChatCreationHistory } from '../../../runtime/client/navigation/desktop-chat-creation-history'
import {
  addEnvironmentFromPairingCode,
  listEnvironments,
  resolveEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  redactRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { connectThroughOwningService } from '../../../runtime/environments/connectivity/runtime-environment-host-service-ops'
import { connectRuntimeEnvironmentStatus } from '../../../runtime/environments/connectivity/runtime-environment-connect-status'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { readSettingsWithRuntimeEnvironmentPreference } from '../../../runtime/environments/catalog/runtime-environment-preference'
import { verifyAndAddRuntimeEnvironmentFromPairingCode } from '../../../runtime/environments/pairing/runtime-environment-pairing-verification'
import { publishVerifiedPairing } from '../../../runtime/environments/pairing/runtime-environment-verified-pairing-publish'
import { getRuntimeEnvironmentStatusSnapshots } from '../../../runtime/environments/connections/runtime-environment-request-connections'
import {
  clearRuntimeEnvironmentManualDisconnect,
  isRuntimeEnvironmentManuallyDisconnected
} from '../../../runtime/environments/connectivity/runtime-environment-manual-disconnect'
import {
  closeLegacySelectorTransport,
  registerRuntimeEnvironmentRemoveHandler,
  type ConnectivityHandlerOptions
} from './runtime-environment-remove-handler'
import {
  answerSharedHostFirst,
  sharedHostEndedAnswer
} from '../../../bots/shared-with-me/runtime-environment-shared-hosts'
import {
  prepareSharedHostOutboundParams,
  scopeSharedHostWindowResponse
} from '../../../runtime/environments/shared-host-folder-scope'
import { getRuntimeEnvironmentStatus } from '../../../runtime/environments/status/runtime-environment-status-probe'
import {
  answerTeammateViewCall,
  answerTeammateViewStatus
} from '../../../runtime/environments/teammate-view/teammate-view-channel'
import { isTeammateViewSelector } from '../../../bots/team-share/teammate-view-caller'
import { noteRuntimeEnvironmentConnectRequested } from '../../../runtime/environments/pairing/runtime-environment-pairing-refusal-registry'
import { publicRuntimeEnvironmentWithHostKey } from '../../../runtime/environments/catalog/runtime-environment-host-key'
import { clearSshCredentialDeclinedForEnvironment } from '../../../ssh/authentication/ssh-credential-decline'
import {
  disconnectManagedHostOfEnvironmentForUser,
  disconnectRuntimeEnvironmentForUser,
  liftSshUserDisconnectForEnvironment
} from '../../../ssh/application/ssh-host-user-disconnect'
import { observeWslOrcadHostResponse } from '../../../wsl/orcad/wsl-orcad-host-environments'
import { getWslHostService } from '../../../wsl/host-lifecycle/wsl-host-service-instance'
import {
  assertWslHostReachable,
  isGatedOffWslHost
} from '../../../wsl/host-lifecycle/wsl-host-gate'
import { getActiveTeamCapabilities } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import type { RemoteServerPolicySettingsReader } from '../../../updater/releases/remote-server-release-policy'

type WindowHost = {
  ipc: IpcHandleRegistrar
  isHostWindowDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
  isFullTrustDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
  isAppWindowDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
}

let stopPairedTeammateViewSwitch: (() => void) | null = null

export function registerRuntimeEnvironmentConnectivityHandlers(
  { store, getUserDataPath, invalidateTransport }: ConnectivityHandlerOptions,
  { ipc, isHostWindowDocument, isFullTrustDocument }: WindowHost
): void {
  stopPairedTeammateViewSwitch?.()
  stopPairedTeammateViewSwitch = onTeamSharingSwitched((on) => {
    if (!on) {
      clearPairedTeammateViews()
    }
  })
  ipc.handle('runtimeEnvironments:desktopCreatedChatIds', () =>
    desktopChatCreationHistory(getUserDataPath()).sessionIds()
  )
  ipc.handle('runtimeEnvironments:getStatusSnapshots', () => getRuntimeEnvironmentStatusSnapshots())
  ipc.handle('runtimeEnvironments:listRelayedWslHosts', (_event, pairedEnvironmentId?: string) =>
    listRelayedWslHosts(getUserDataPath(), pairedEnvironmentId)
  )
  onRelayedWslHostListStale((pairedEnvironmentId) => {
    broadcastToAllWindows(RELAYED_WSL_HOST_LIST_STALE_CHANNEL, pairedEnvironmentId)
  })
  ipc.handle('runtimeEnvironments:list', async () => {
    const environments = (await listEnvironments(getUserDataPath())).filter(
      (environment) => !isGatedOffWslHost(environment)
    )
    await readSettingsWithRuntimeEnvironmentPreference(store, getUserDataPath())
    return environments.map(publicRuntimeEnvironmentWithHostKey)
  })
  ipc.handle(
    'runtimeEnvironments:addFromPairingCode',
    async (
      event,
      args: { name: string; pairingCode: string }
    ): Promise<{ environment: PublicKnownRuntimeEnvironment }> => {
      if (!isFullTrustDocument(event)) {
        throw new Error('Adding a paired server requires a full Orca window.')
      }
      // An unverified code must not replace a working pairing.
      const environment = await addEnvironmentFromPairingCode(getUserDataPath(), {
        ...args,
        pairingCode: withTestRelayReach(args.pairingCode)
      })
      clearRuntimeEnvironmentManualDisconnect(environment.id)
      return { environment: redactRuntimeEnvironment(environment) }
    }
  )
  ipc.handle(
    'runtimeEnvironments:verifyAndAddFromPairingCode',
    async (event, args: { name: string; pairingCode: string; allowLoopback?: boolean }) => {
      if (!isFullTrustDocument(event)) {
        throw new Error('Adding a paired server requires a full Orca window.')
      }
      const result = await verifyAndAddRuntimeEnvironmentFromPairingCode(getUserDataPath(), args)
      if (result.ok) {
        await publishVerifiedPairing(
          getUserDataPath(),
          result,
          result.updatedExisting ? { invalidateTransport } : null
        )
      }
      return result
    }
  )
  ipc.handle(
    'runtimeEnvironments:probeBootstrapPairing',
    (_event, args: { pairingCode: unknown }) => probeBootstrapPairing(args?.pairingCode)
  )
  ipc.handle(
    'runtimeEnvironments:bindTeammateView',
    (event, args: { view: unknown; environmentId: unknown }) => {
      if (isFullTrustDocument(event) && teamSharingOn()) {
        bindPairedTeammateView(args.view, args.environmentId)
      }
    }
  )
  ipc.handle('runtimeEnvironments:resolve', async (_event, args: { selector: string }) =>
    redactRuntimeEnvironment(await resolveEnvironment(getUserDataPath(), args.selector))
  )
  registerRuntimeEnvironmentRemoveHandler({ store, getUserDataPath, invalidateTransport }, ipc)
  ipc.handle(
    'runtimeEnvironments:disconnect',
    async (
      event,
      args: { selector: string }
    ): Promise<{ disconnected: PublicKnownRuntimeEnvironment }> => {
      if (!isFullTrustDocument(event)) {
        throw new Error('Disconnecting a paired server requires a full Orca window.')
      }
      const environment = await resolveEnvironment(getUserDataPath(), args.selector)
      const runtimeLayer = { userDataPath: getUserDataPath(), invalidateTransport }
      await disconnectRuntimeEnvironmentForUser(environment.id, runtimeLayer)
      closeLegacySelectorTransport(args.selector, environment.id)
      // Also clear the managed host SSH connection shown in Settings (#30085).
      await disconnectManagedHostOfEnvironmentForUser(environment, runtimeLayer)
      getWslHostService()?.disconnectedByUser(environment.id)
      return { disconnected: redactRuntimeEnvironment(environment) }
    }
  )
  ipc.handle(
    'runtimeEnvironments:connect',
    async (
      event,
      args: { selector: string; timeoutMs?: number }
    ): Promise<RuntimeRpcResponse<RuntimeStatus>> => {
      if (isTeammateViewSelector(args.selector)) {
        return answerTeammateViewStatus(args.selector, isHostWindowDocument(event))
      }
      const relayed = parseRelayedWslHostEnvironmentId(args.selector)
      if (relayed) {
        return await connectRelayedWslHost(getUserDataPath(), relayed, args.timeoutMs)
      }
      // An ended share answers as one, before its host is resolved (it no longer resolves).
      const ended = await sharedHostEndedAnswer(args.selector, 'status.get')
      if (ended && !ended.ok) {
        return ended
      }
      const environment = await resolveEnvironment(getUserDataPath(), args.selector)
      assertWslHostReachable(environment)
      clearRuntimeEnvironmentManualDisconnect(environment.id)
      noteRuntimeEnvironmentConnectRequested(environment.id)
      clearRelayDialHolds(environment.id)
      clearSshCredentialDeclinedForEnvironment(environment)
      await liftSshUserDisconnectForEnvironment(environment)
      await connectThroughOwningService(environment)
      return connectRuntimeEnvironmentStatus(getUserDataPath(), environment, args.timeoutMs)
    }
  )
}

export function registerRuntimeEnvironmentPassiveHandlers(
  host: WindowHost,
  getUserDataPath: () => string,
  readDesktopConnectorAccount: () => string | null = () => null,
  recordAnswer?: RecordRuntimeEnvironmentAnswer,
  settingsReader?: RemoteServerPolicySettingsReader
): void {
  registerPassiveStatusHandler(host, getUserDataPath)
  registerPassiveCallHandler(
    host,
    getUserDataPath,
    readDesktopConnectorAccount,
    recordAnswer,
    settingsReader
  )
}

function registerPassiveStatusHandler(
  { ipc, isHostWindowDocument }: WindowHost,
  getUserDataPath: () => string
): void {
  ipc.handle(
    'runtimeEnvironments:getStatus',
    async (
      event,
      args: { selector: string; timeoutMs?: number; observeOnly?: true; force?: true }
    ): Promise<RuntimeRpcResponse<RuntimeStatus>> => {
      if (isTeammateViewSelector(args.selector)) {
        return answerTeammateViewStatus(args.selector, isHostWindowDocument(event))
      }
      const ended = await sharedHostEndedAnswer(args.selector, 'status.get')
      if (ended && !ended.ok) {
        return ended
      }
      const environment = await resolveEnvironment(getUserDataPath(), args.selector)
      if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        return manuallyDisconnectedResponse(environment)
      }
      const response = await getRuntimeEnvironmentStatus(
        getUserDataPath(),
        environment.id,
        args.timeoutMs,
        { observeOnly: args.observeOnly, force: args.force }
      )
      observeWslOrcadHostResponse(environment.id, 'status.get', response)
      if (isRuntimeEnvironmentManuallyDisconnected(environment.id)) {
        return manuallyDisconnectedResponse(environment)
      }
      if (
        response.ok &&
        response.result.remoteUpdateSupport?.automatic &&
        getActiveTeamCapabilities()?.teamPolicy !== undefined
      ) {
        const { gateStatusResponseWithClientPolicy } =
          await import('../../../updater/releases/remote-server-release-policy')
        return gateStatusResponseWithClientPolicy(response)
      }
      return response
    }
  )
}

function registerPassiveCallHandler(
  { ipc, isHostWindowDocument, isAppWindowDocument }: WindowHost,
  getUserDataPath: () => string,
  readDesktopConnectorAccount: () => string | null,
  recordAnswer?: RecordRuntimeEnvironmentAnswer,
  settingsReader?: RemoteServerPolicySettingsReader
): void {
  ipc.handle(
    'runtimeEnvironments:call',
    async (event, args: WindowCallArgs): Promise<RuntimeRpcResponse<unknown>> => {
      if (isTeammateViewSelector(args.selector)) {
        return answerTeammateViewCall(args, isHostWindowDocument(event))
      }
      if (!isAppWindowDocument(event)) {
        throw new Error('Calling a paired server requires an Orca window.')
      }
      const relayed = relayedWslHostCall(getUserDataPath(), args)
      if (relayed) {
        return relayed
      }
      // Un-scope before answerSharedHostFirst and main-side observers so held sends and records stay raw.
      const rawParams = prepareSharedHostOutboundParams(args.selector, args.method, args.params)
      // A shared agent's share answers first, before its host is resolved (an ended one isn't).
      const response = await answerSharedHostFirst(
        args.selector,
        args.method,
        rawParams,
        (method, params) =>
          callFromWindow(
            getUserDataPath,
            recordAnswer,
            { ...args, method, params },
            settingsReader,
            readDesktopConnectorAccount
          )
      )
      return scopeSharedHostWindowResponse(args.selector, args.method, response)
    }
  )
}

export function registerSavedServerCalls(
  store: ConnectivityHandlerOptions['store'],
  host: WindowHost,
  readDesktopConnectorAccount: () => string | null,
  registerDesktopCalls?: (store: ConnectivityHandlerOptions['store']) => void
): void {
  const getUserDataPath = getRuntimeEnvironmentRegistryRoot
  const options = {
    store,
    getUserDataPath,
    invalidateTransport: invalidateRuntimeEnvironmentTransport
  }
  registerRuntimeEnvironmentConnectivityHandlers(options, host)
  registerRuntimeEnvironmentPortForwardHandlers(
    {
      getUserDataPath,
      savedForwards: store.parts.pairedPortForwards,
      getStatusSnapshots: getRuntimeEnvironmentStatusSnapshots
    },
    host.ipc
  )
  registerRuntimeEnvironmentPassiveHandlers(
    host,
    getUserDataPath,
    readDesktopConnectorAccount,
    (environment, method, response) => {
      recordHostRepoCatalogAnswer(
        store.parts.hostRepoCatalogSnapshots,
        environment,
        method,
        response
      )
      noteWslHostWorktreeListing(environment, method, response)
    },
    store
  )
  registerDesktopCalls?.(store)
  registerLazyRuntimeEnvironmentHandlers(options, host.ipc)
}
