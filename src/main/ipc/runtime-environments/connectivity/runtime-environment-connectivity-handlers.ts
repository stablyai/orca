import {
  connectRelayedWslHost,
  relayedWslHostCall
} from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-calls'
import { parseRelayedWslHostEnvironmentId } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { listRelayedWslHosts } from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-list'
import { onRelayedWslHostListStale } from '../../../runtime/environments/relayed-wsl/relayed-wsl-host-connection'
import { RELAYED_WSL_HOST_LIST_STALE_CHANNEL } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-list-channel'
import { withTestRelayReach } from '../../../../shared/remote-runtime/pairing/runtime-relay-endpoint'
import { clearRelayDialHolds } from '../../../runtime/environments/connections/runtime-environment-relay-link'
import { BrowserWindow, ipcMain } from 'electron'
import {
  bindPairedTeammateView,
  clearPairedTeammateViews
} from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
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
} from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  redactRuntimeEnvironment,
  type PublicKnownRuntimeEnvironment
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { connectThroughOwningService } from '../../../runtime/environments/connectivity/runtime-environment-host-service-ops'
import { connectRuntimeEnvironmentStatus } from '../../../runtime/environments/connectivity/runtime-environment-connect-status'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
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
import { isHostWindowDocument } from '../host-window-document'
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

let stopPairedTeammateViewSwitch: (() => void) | null = null

export function registerRuntimeEnvironmentConnectivityHandlers({
  store,
  getUserDataPath,
  invalidateTransport
}: ConnectivityHandlerOptions): void {
  stopPairedTeammateViewSwitch?.()
  stopPairedTeammateViewSwitch = onTeamSharingSwitched((on) => {
    if (!on) {
      clearPairedTeammateViews()
    }
  })
  ipcMain.handle('runtimeEnvironments:desktopCreatedChatIds', () =>
    desktopChatCreationHistory(getUserDataPath()).sessionIds()
  )
  ipcMain.handle('runtimeEnvironments:getStatusSnapshots', () =>
    getRuntimeEnvironmentStatusSnapshots()
  )
  ipcMain.handle(
    'runtimeEnvironments:listRelayedWslHosts',
    (_event, pairedEnvironmentId?: string) =>
      listRelayedWslHosts(getUserDataPath(), pairedEnvironmentId)
  )
  onRelayedWslHostListStale((pairedEnvironmentId) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(RELAYED_WSL_HOST_LIST_STALE_CHANNEL, pairedEnvironmentId)
      }
    }
  })
  ipcMain.handle('runtimeEnvironments:list', async () => {
    const environments = (await listEnvironments(getUserDataPath())).filter(
      (environment) => !isGatedOffWslHost(environment)
    )
    await readSettingsWithRuntimeEnvironmentPreference(store, getUserDataPath())
    return environments.map(publicRuntimeEnvironmentWithHostKey)
  })
  ipcMain.handle(
    'runtimeEnvironments:addFromPairingCode',
    async (
      _event,
      args: { name: string; pairingCode: string }
    ): Promise<{ environment: PublicKnownRuntimeEnvironment }> => {
      // An unverified code must not replace a working pairing.
      const environment = await addEnvironmentFromPairingCode(getUserDataPath(), {
        ...args,
        pairingCode: withTestRelayReach(args.pairingCode)
      })
      clearRuntimeEnvironmentManualDisconnect(environment.id)
      return { environment: redactRuntimeEnvironment(environment) }
    }
  )
  ipcMain.handle(
    'runtimeEnvironments:verifyAndAddFromPairingCode',
    async (_event, args: { name: string; pairingCode: string; allowLoopback?: boolean }) => {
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
  ipcMain.handle(
    'runtimeEnvironments:bindTeammateView',
    (_event, args: { view: unknown; environmentId: unknown }) => {
      if (teamSharingOn()) {
        bindPairedTeammateView(args.view, args.environmentId)
      }
    }
  )
  ipcMain.handle('runtimeEnvironments:resolve', async (_event, args: { selector: string }) =>
    redactRuntimeEnvironment(await resolveEnvironment(getUserDataPath(), args.selector))
  )
  registerRuntimeEnvironmentRemoveHandler({ store, getUserDataPath, invalidateTransport })
  ipcMain.handle(
    'runtimeEnvironments:disconnect',
    async (
      _event,
      args: { selector: string }
    ): Promise<{ disconnected: PublicKnownRuntimeEnvironment }> => {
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
  ipcMain.handle(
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
  getUserDataPath: () => string,
  readDesktopConnectorAccount: () => string | null = () => null,
  recordAnswer?: RecordRuntimeEnvironmentAnswer,
  settingsReader?: RemoteServerPolicySettingsReader
): void {
  registerPassiveStatusHandler(getUserDataPath)
  registerPassiveCallHandler(
    getUserDataPath,
    readDesktopConnectorAccount,
    recordAnswer,
    settingsReader
  )
}

function registerPassiveStatusHandler(getUserDataPath: () => string): void {
  ipcMain.handle(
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

export type WindowCallAbortSender = {
  readonly id: number
  isDestroyed?: () => boolean
  once?: (event: 'destroyed', listener: () => void) => unknown
  off?: (event: 'destroyed', listener: () => void) => unknown
}

export class WindowCallAbortRegistry {
  private readonly senders = new Map<
    number,
    {
      sender: WindowCallAbortSender
      calls: Map<string, AbortController>
      onDestroyed: () => void
    }
  >()

  register(
    sender: WindowCallAbortSender,
    callId: string
  ): { signal: AbortSignal; dispose: () => void } {
    const controller = new AbortController()
    if (sender.isDestroyed?.()) {
      controller.abort()
      return { signal: controller.signal, dispose: () => {} }
    }
    let entry = this.senders.get(sender.id)
    if (!entry) {
      const onDestroyed = (): void => this.abortSender(sender.id)
      entry = { sender, calls: new Map(), onDestroyed }
      this.senders.set(sender.id, entry)
      sender.once?.('destroyed', onDestroyed)
    }
    entry.calls.set(callId, controller)
    return {
      signal: controller.signal,
      dispose: () => {
        const current = this.senders.get(sender.id)
        if (!current || current.calls.get(callId) !== controller) {
          return
        }
        current.calls.delete(callId)
        this.cleanupIfEmpty(sender.id, current)
      }
    }
  }

  cancel(senderId: number, callId: string): boolean {
    const entry = this.senders.get(senderId)
    const controller = entry?.calls.get(callId)
    if (!entry || !controller) {
      return false
    }
    entry.calls.delete(callId)
    this.cleanupIfEmpty(senderId, entry)
    controller.abort()
    return true
  }

  abortSender(senderId: number): void {
    const entry = this.senders.get(senderId)
    if (!entry) {
      return
    }
    this.senders.delete(senderId)
    entry.sender.off?.('destroyed', entry.onDestroyed)
    for (const controller of entry.calls.values()) {
      controller.abort()
    }
    entry.calls.clear()
  }

  get activeSenderCount(): number {
    return this.senders.size
  }

  get activeCallCount(): number {
    let total = 0
    for (const entry of this.senders.values()) {
      total += entry.calls.size
    }
    return total
  }

  private cleanupIfEmpty(
    senderId: number,
    entry: {
      sender: WindowCallAbortSender
      calls: Map<string, AbortController>
      onDestroyed: () => void
    }
  ): void {
    if (entry.calls.size > 0) {
      return
    }
    this.senders.delete(senderId)
    entry.sender.off?.('destroyed', entry.onDestroyed)
  }
}

function registerPassiveCallHandler(
  getUserDataPath: () => string,
  readDesktopConnectorAccount: () => string | null,
  recordAnswer?: RecordRuntimeEnvironmentAnswer,
  settingsReader?: RemoteServerPolicySettingsReader
): void {
  const activeCalls = new WindowCallAbortRegistry()
  ipcMain.handle(
    'runtimeEnvironments:cancelCall',
    (event, args: { callId?: unknown }): { cancelled: boolean } => ({
      cancelled:
        typeof args?.callId === 'string' && args.callId.length > 0
          ? activeCalls.cancel(event.sender.id, args.callId)
          : false
    })
  )
  ipcMain.handle(
    'runtimeEnvironments:call',
    async (event, args: WindowCallArgs): Promise<RuntimeRpcResponse<unknown>> => {
      if (isTeammateViewSelector(args.selector)) {
        return answerTeammateViewCall(args, isHostWindowDocument(event))
      }
      const relayed = relayedWslHostCall(getUserDataPath(), args)
      if (relayed) {
        return relayed
      }
      const abortRegistration =
        typeof args.callId === 'string' && args.callId.length > 0
          ? activeCalls.register(event.sender, args.callId)
          : null
      try {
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
              readDesktopConnectorAccount,
              abortRegistration?.signal
            )
        )
        return scopeSharedHostWindowResponse(args.selector, args.method, response)
      } catch (error) {
        if (abortRegistration?.signal.aborted) {
          return {
            id: args.method,
            ok: false,
            error: { code: 'aborted', message: 'Runtime request aborted' }
          }
        }
        throw error
      } finally {
        abortRegistration?.dispose()
      }
    }
  )
}
