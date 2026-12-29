// A teammate's connection that names another teammate's workspace (`teammateView` on its auth): each
// call runs as the owner's window view of that workspace runs (teammate-view-channel.ts), on a device
// of its own beside the viewer's, the viewer acting.
import type { Bot } from '../../../shared/bot-types'
import type { TeammateViewAuth } from '../../../shared/remote-runtime/pairing/teammate-view-auth'
import type { PersonWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcRequest } from '../../runtime/rpc/core'
import { viewCallParamsToHome } from '../../runtime/environments/teammate-view/teammate-view-call-fingerprint'
import { teammateViewWindowMode } from './teammate-rules'
import {
  ownerDeviceViewCaller,
  peerTeammateViewCaller,
  peerViewDeviceOfSocket
} from './teammate-view-caller'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { SessionTabListsPart } from '../../runtime/session-tabs/publication/session-tab-lists-part'
import { botSharedWithAccount } from './bot-share-access'

export type PeerViewRoute =
  /** The viewer named no one, or what it calls is its own device's fact. */
  | { kind: 'own' }
  /** Run as the viewed teammate's device: params name the Home, answers the view (`view`). */
  | {
      kind: 'view'
      request: RpcRequest
      deviceId: string
      callerScope: BotShareCallerScope
      view: PersonWorkspaceKey
    }
  /** Open and quiet, as on the owner's view: a stream its own connection already has. */
  | { kind: 'quiet' }
  /** The view is not (or no longer) allowed: refused as a call naming an unknown person is. */
  | { kind: 'refused' }

export function routePeerViewRequest(
  request: RpcRequest,
  viewer: { scope: BotShareCallerScope; deviceId: string; view: TeammateViewAuth | undefined },
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): PeerViewRoute {
  return viewer.view
    ? routeViewRequest(
        request,
        peerTeammateViewCaller(viewer.scope, viewer.deviceId, viewer.view, bots)
      )
    : { kind: 'own' }
}

/** An owner's own paired device whose connection names a teammate's workspace: each call runs as
 *  his window's view of it does, on a device of its own beside his device. */
export function routeOwnerDeviceViewRequest(
  request: RpcRequest,
  viewer: { deviceId: string; view: TeammateViewAuth | undefined },
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): PeerViewRoute {
  return viewer.view
    ? routeViewRequest(request, ownerDeviceViewCaller(viewer.deviceId, viewer.view, bots))
    : { kind: 'own' }
}

function routeViewRequest(
  request: RpcRequest,
  caller: ReturnType<typeof peerTeammateViewCaller>
): PeerViewRoute {
  if (!caller) {
    return { kind: 'refused' }
  }
  const mode = teammateViewWindowMode(request.method)
  if (mode === 'own-fact') {
    return { kind: 'own' }
  }
  if (mode === 'quiet-stream') {
    return { kind: 'quiet' }
  }
  return {
    kind: 'view',
    request: {
      ...request,
      params: viewCallParamsToHome(request.method, request.params, caller.key)
    },
    deviceId: caller.pairedDeviceId,
    callerScope: caller.callerScope,
    view: caller.key
  }
}

/** Whether a socket's view of a teammate's workspace no longer resolves (that share ended or was
 *  declined, or the viewer's own), so the socket closes; false for any socket that names no view. */
export function peerViewEnded(
  device: {
    deviceId: string
    botShare?: { botId: string; accountId: string }
    teammateView?: TeammateViewAuth
  },
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): boolean {
  if (!device.teammateView) {
    return false
  }
  if (!device.botShare) {
    return !ownerDeviceViewCaller(device.deviceId, device.teammateView, bots)
  }
  const viewer: BotShareCallerScope = { kind: 'bot-share', ...device.botShare, workspaceTier: true }
  return (
    !botSharedWithAccount(bots, device.botShare) ||
    !peerTeammateViewCaller(viewer, device.deviceId, device.teammateView, bots)
  )
}

/** A view of another teammate's workspace keeps no picks past its socket, as the owner's doesn't. */
export function forgetPeerViewPicks(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      tabs: Pick<SessionTabListsPart, 'forgetClientNavigationState'>
    }
  },
  device: Parameters<typeof peerViewDeviceOfSocket>[0]
): void {
  const view = peerViewDeviceOfSocket(device, runtime.parts.bots.records.list())
  if (view) {
    runtime.parts.tabs.forgetClientNavigationState(view)
  }
}
