import type { MobileRpcMethodRoute } from '../server/runtime-rpc-mobile-method-routing'

/** Which host answers a phone's call; `refused` keeps the method from phones. */
type RpcPhoneAccess = MobileRpcMethodRoute | 'refused'

/** When a teammate's call stays off the host's own window; teammate-rules.ts has each check. */
export type HostWindowCondition =
  | 'activatesOnlyForCaller'
  | 'callerNavigation'
  | 'clientPlacement'
  | 'ownClientPage'
  | 'unfocusedInOwnList'
  | 'namedTerminal'
  | 'ownOrShownHostPage'

/** What a teammate may do with a method they reach. teammate-rules.ts explains each value. */
export type RpcTeammateReach = {
  readonly class: 'scoped' | 'filtered' | 'own'
  /** When it moves the host's own window, which refuses the call: never, on every call, or unless the condition holds. */
  readonly hostWindow: 'none' | 'always' | HostWindowCondition
  /** Set when it writes the tab list of the workspace it names: the host's, or the caller's own. */
  readonly homeTabs?: 'hostList' | 'ownWorkspace'
  /** Whether a team Member, who may use the agent but not change it, may call it too, held to the
   *  agent's chats and Home (teammate-call-admission.ts). Unsaid, they may not. */
  readonly member?: boolean
  /** Opens with the levels (`bot-levels-release.ts`); until then refused to every teammate. */
  readonly withLevels?: true
}

/** The reaches a team Member has too, never on the host's window. */
export const MEMBER_SCOPED: RpcTeammateReach = { class: 'scoped', hostWindow: 'none', member: true }
export const MEMBER_FILTERED: RpcTeammateReach = {
  class: 'filtered',
  hostWindow: 'none',
  member: true
}
export const MEMBER_OWN: RpcTeammateReach = { class: 'own', hostWindow: 'none', member: true }
/** For a teammate with full access, not a team Member: what changes the agent itself. */
export const FULL_ACCESS_SCOPED: RpcTeammateReach = {
  class: 'scoped',
  hostWindow: 'none',
  member: false,
  withLevels: true
}

/** `accountWide` is refused too, whatever `share` says: it would change the owner's other agents. */
type RpcTeammateAccess = 'refused' | 'accountWide' | RpcTeammateReach

/** Who besides the owner and paired computers may call a method; see `permission` and `share` for those. */
export type RpcMethodCallers = {
  readonly phone: RpcPhoneAccess
  /** Set when a phone's call may name a file in any of a task's folders. */
  readonly phoneTaskFiles?: true
  readonly teammate: RpcTeammateAccess
  /** Set when a window viewing a teammate's workspace does not call it as that teammate's device:
   *  it reads a fact of the viewer's own host, or opens a stream that stays silent. */
  readonly viewWindow?: 'own-fact' | 'quiet-stream'
}
