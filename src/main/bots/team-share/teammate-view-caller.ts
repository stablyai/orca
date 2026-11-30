// The host's own window viewing a teammate's workspace acts as one more device of that teammate: its
// calls run with their scope (marked as the owner's view) on a device of its own, and name the
// workspace by the window's key for it (`person:`) where the teammate's devices name the Home.
import type { Bot } from '../../../shared/bot-types'
import { botShareUsable } from '../../../shared/bots/bot-team-shares'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../shared/workspace/identity/person-workspace-key'
import type {
  BotShareCallerScope,
  RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import { withWorkspaceIds } from './teammate-wire-workspace-values'

/** The window's environment selector for its view of a teammate's workspace. */
const TEAMMATE_VIEW_SELECTOR_PREFIX = 'teammate-view:'
const VIEW_DEVICE_PREFIX = 'owner-view:'

export function teammateViewKeyOf(selector: string | null | undefined): PersonWorkspaceKey | null {
  if (!selector?.startsWith(TEAMMATE_VIEW_SELECTOR_PREFIX)) {
    return null
  }
  const key = selector.slice(TEAMMATE_VIEW_SELECTOR_PREFIX.length)
  return isPersonWorkspaceKey(key) ? key : null
}

export function isTeammateViewSelector(selector: string | null | undefined): boolean {
  return selector?.startsWith(TEAMMATE_VIEW_SELECTOR_PREFIX) === true
}

/** The view's own device, whose picks are its own and are never saved. */
function teammateViewDeviceId(key: PersonWorkspaceKey): string {
  return `${VIEW_DEVICE_PREFIX}${key}`
}

export function isTeammateViewDevice(deviceId: string): boolean {
  return deviceId.startsWith(VIEW_DEVICE_PREFIX)
}

/** The teammate a view device is one more device of. */
export function teammateOfViewDevice(
  deviceId: string
): { botId: string; accountId: string } | null {
  const ref = isTeammateViewDevice(deviceId)
    ? parsePersonWorkspaceKey(deviceId.slice(VIEW_DEVICE_PREFIX.length))
    : null
  return ref ? { botId: ref.botId, accountId: ref.accountId } : null
}

export function isOwnersView(scope: RpcCallerScope | undefined): boolean {
  return scope?.kind === 'bot-share' && scope.viewedBy === 'owner'
}

export type TeammateViewCaller = {
  callerScope: BotShareCallerScope
  pairedDeviceId: string
  home: string
}

/** The caller a view's calls run as; null unless the agent is hosted here with that Home and its
 *  share with the account was accepted and is still usable, as a teammate's device needs. */
export function teammateViewCaller(
  key: PersonWorkspaceKey,
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId' | 'shares'>[]
): TeammateViewCaller | null {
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
