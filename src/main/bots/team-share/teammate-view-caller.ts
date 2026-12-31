// The host's own window viewing a teammate's workspace acts as one more device of that teammate: its
// calls run with their scope (marked as the owner's view) on a device of its own, and name the
// workspace by the window's key for it (`person:`) where the teammate's devices name the Home. Another
// teammate's connection that names them (`teammateView` on its auth) is one more such device, its
// viewer that teammate.
import { pairedTeammateViewHost } from '#shared/remote-runtime/pairing/paired-teammate-views'
import { teamSharingOn } from './team-sharing-switch'
import type { Bot } from '#shared/bot-types'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import {
  homeOfPersonWorkspace,
  parsePersonWorkspaceKey,
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey,
  type PersonWorkspaceKey
} from '#shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { isTeammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import type {
  BotShareCallerScope,
  RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import { withWorkspaceIds } from './teammate-wire-workspace-values'
import { sharedHostKey } from '#shared/remote-runtime/pairing/shared-host-keys'
import type { TeammateViewAuth } from '#shared/remote-runtime/pairing/teammate-view-auth'

const VIEW_DEVICE_PREFIX = 'owner-view:'
const PEER_VIEW_DEVICE_PREFIX = 'peer-view:'

/** The window's environment selector for its view of a teammate's workspace (`teammateViewOwner`)
 *  that this computer answers in-process: the agent is hosted here. A view on an agent shared with
 *  this computer goes to its host, as that share's own calls do (shared-bot-host-key.ts). */
export function isTeammateViewSelector(selector: string | null | undefined): boolean {
  return (
    typeof selector === 'string' &&
    isTeammateViewOwner(selector) &&
    !sharedHostKey(selector) &&
    !pairedTeammateViewHost(selector)
  )
}

/** The view's own device, whose picks are its own and are never saved. */
function teammateViewDeviceId(key: PersonWorkspaceKey): string {
  return `${VIEW_DEVICE_PREFIX}${key}`
}

/** A teammate's view of another's workspace: its own device, beside the viewer's own (`/` never
 *  appears in an encoded device id). */
function peerViewDeviceId(viewerDeviceId: string, key: PersonWorkspaceKey): string {
  return `${PEER_VIEW_DEVICE_PREFIX}${encodeURIComponent(viewerDeviceId)}/${key}`
}

/** The device a socket's view of a teammate runs on (a teammate's share socket, or an owner's
 *  paired device naming the agent), read without their share (which may be gone): its picks end
 *  with the socket. Null for a socket that names no view. */
export function peerViewDeviceOfSocket(
  device: { deviceId: string; botShare?: { botId: string }; teammateView?: TeammateViewAuth },
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[]
): string | null {
  const botId = device.botShare?.botId ?? device.teammateView?.botId
  const bot = botId !== undefined && bots.find((entry) => entry.id === botId)
  return bot && device.teammateView
    ? peerViewDeviceId(
        device.deviceId,
        personWorkspaceKey({
          folderWorkspaceId: bot.folderWorkspaceId,
          botId: bot.id,
          accountId: device.teammateView.accountId
        })
      )
    : null
}

function parsePeerViewDevice(deviceId: string): { viewer: string; key: string } | null {
  if (!deviceId.startsWith(PEER_VIEW_DEVICE_PREFIX)) {
    return null
  }
  const rest = deviceId.slice(PEER_VIEW_DEVICE_PREFIX.length)
  const slash = rest.indexOf('/')
  try {
    return slash > 0
      ? { viewer: decodeURIComponent(rest.slice(0, slash)), key: rest.slice(slash + 1) }
      : null
  } catch {
    return null
  }
}

export function isTeammateViewDevice(deviceId: string): boolean {
  return deviceId.startsWith(VIEW_DEVICE_PREFIX) || parsePeerViewDevice(deviceId) !== null
}

/** The teammate's share device a peer view runs beside; null for the owner's view and any other. */
export function viewerDeviceOfView(deviceId: string): string | null {
  return parsePeerViewDevice(deviceId)?.viewer ?? null
}

/** The teammate a view device is one more device of. */
export function teammateOfViewDevice(
  deviceId: string
): { botId: string; accountId: string } | null {
  const key = deviceId.startsWith(VIEW_DEVICE_PREFIX)
    ? deviceId.slice(VIEW_DEVICE_PREFIX.length)
    : parsePeerViewDevice(deviceId)?.key
  const ref = key ? parsePersonWorkspaceKey(key) : null
  // A view of the owner's own workspace is a device of no teammate's: it reads and writes his list.
  return ref && ref.accountId !== OWNER_VIEW_ACCOUNT
    ? { botId: ref.botId, accountId: ref.accountId }
    : null
}

export function isOwnersView(scope: RpcCallerScope | undefined): boolean {
  return scope?.kind === 'bot-share' && scope.viewedBy === 'owner'
}

/** Who acts on a call: the owner on his view, the viewing teammate on theirs, else the caller's
 *  own scope. Null for a caller that is not a teammate's. */
export function actingShareScopeOf(scope: RpcCallerScope | undefined): BotShareCallerScope | null {
  if (scope?.kind !== 'bot-share' || scope.viewedBy === 'owner') {
    return null
  }
  if (!scope.viewedBy) {
    return scope
  }
  return {
    kind: 'bot-share',
    botId: scope.botId,
    accountId: scope.viewedBy.accountId,
    ...(scope.workspaceTier ? { workspaceTier: true as const } : {}),
    ...(scope.member ? { member: true as const } : {}),
    ...(scope.paused ? { paused: true as const } : {}),
    ...(scope.viewOnly ? { viewOnly: true as const } : {})
  }
}

export type TeammateViewCaller = {
  callerScope: BotShareCallerScope
  pairedDeviceId: string
  home: string
}

/** The caller a view's calls run as; null unless sharing is on, the agent is hosted here with that
 *  Home and its share with the account was accepted and is still usable, as a teammate's device needs. */
export function teammateViewCaller(
  key: PersonWorkspaceKey,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): TeammateViewCaller | null {
  if (!teamSharingOn()) {
    return null
  }
  const ref = parsePersonWorkspaceKey(key)
  const home = homeOfPersonWorkspace(key)
  const agent = ref ? bots.find((bot) => bot.id === ref.botId) : undefined
  const live = agent?.shares?.some(
    (share) =>
      share.kind === 'account' &&
      share.accountId === ref?.accountId &&
      share.acceptedAt !== undefined &&
      botShareUsable(share)
  )
  if (!ref || !home || agent?.folderWorkspaceId !== ref.folderWorkspaceId || !live) {
    return null
  }
  return {
    callerScope: {
      kind: 'bot-share',
      botId: ref.botId,
      accountId: ref.accountId,
      workspaceTier: true,
      viewedBy: 'owner'
    },
    pairedDeviceId: teammateViewDeviceId(key),
    home
  }
}

/** The caller a teammate's connection naming another teammate's workspace runs as: that teammate's
 *  view, as the owner's window has it, viewed by the caller. Null unless the caller works in the
 *  agent's workspaces and names someone else whose share is accepted and usable. */
export function peerTeammateViewCaller(
  viewer: BotShareCallerScope,
  viewerDeviceId: string,
  view: TeammateViewAuth,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): (TeammateViewCaller & { key: PersonWorkspaceKey }) | null {
  const agent = bots.find((bot) => bot.id === viewer.botId)
  if (!agent || !viewer.workspaceTier || viewer.viewOnly || view.accountId === viewer.accountId) {
    return null
  }
  const key = personWorkspaceKey({
    folderWorkspaceId: agent.folderWorkspaceId,
    botId: agent.id,
    accountId: view.accountId
  })
  if (view.accountId === OWNER_VIEW_ACCOUNT) {
    // The owner's own workspace: his list, the viewer acting as themselves.
    return {
      key,
      home: folderWorkspaceKey(agent.folderWorkspaceId),
      callerScope: { ...viewer, viewsOwnerList: true },
      pairedDeviceId: peerViewDeviceId(viewerDeviceId, key)
    }
  }
  const caller = teammateViewCaller(key, bots)
  return caller
    ? {
        key,
        home: caller.home,
        callerScope: {
          ...caller.callerScope,
          viewedBy: { accountId: viewer.accountId },
          // What the viewer may do, not whose list it is.
          ...(viewer.member ? { member: true as const } : {}),
          ...(viewer.paused ? { paused: true as const } : {})
        },
        pairedDeviceId: peerViewDeviceId(viewerDeviceId, key)
      }
    : null
}

/** The caller an owner's own paired device naming a teammate's workspace runs as: the owner's view
 *  of it, as his window here has it, on a device of its own beside his. Null unless that teammate's
 *  share is accepted and usable (and sharing is on). */
export function ownerDeviceViewCaller(
  viewerDeviceId: string,
  view: TeammateViewAuth,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): (TeammateViewCaller & { key: PersonWorkspaceKey }) | null {
  const agent = bots.find((bot) => bot.id === view.botId)
  if (!agent) {
    return null
  }
  const key = personWorkspaceKey({
    folderWorkspaceId: agent.folderWorkspaceId,
    botId: agent.id,
    accountId: view.accountId
  })
  const caller = teammateViewCaller(key, bots)
  return caller ? { ...caller, key, pairedDeviceId: peerViewDeviceId(viewerDeviceId, key) } : null
}

/** Swaps one workspace for another wherever a value names a workspace, as an id or a selector. */
function swapWorkspace(value: unknown, from: string, to: string): unknown {
  const selector = `id:${from}`
  return withWorkspaceIds(value, (id) => (id === from ? to : id === selector ? `id:${to}` : id))
}

/** A view's params as a teammate's device sends them: the Home where the window names the view. */
export function viewParamsToHome(params: unknown, key: PersonWorkspaceKey): unknown {
  const home = homeOfPersonWorkspace(key)
  return home ? swapWorkspace(params, key, home) : params
}

/** A teammate-scoped answer as the window keys it: the view where their devices read the Home. */
export function homeAnswerToView(answer: unknown, key: PersonWorkspaceKey): unknown {
  const home = homeOfPersonWorkspace(key)
  return home ? swapWorkspace(answer, home, key) : answer
}
