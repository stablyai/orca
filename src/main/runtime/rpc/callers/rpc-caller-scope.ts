/** Transport stamps proven scope; unstamped calls are local desktop/owner CLI. Non-owner methods require an explicitly granted permission. */
import { MOBILE_RPC_METHOD_ALLOWLIST } from '../server/runtime-rpc-mobile-method-allowlist'
import { teammateMethodClass } from '../../../bots/team-share/teammate-rules'
import type { RpcMethodPermission, RuntimeDeviceGrant } from './rpc-method-permission'
import type { RpcMethodShare } from '../../../../shared/bots/bot-share-rpc-methods'
import { projectScopedMethodRule } from './project-scoped-methods'
import { projectScopedMethodDenial } from '../../../../shared/remote-runtime/pairing/project-scoped-method-names'

/** A pairing held to some of the host's projects (`DeviceEntry.projectAccess`): only the methods
 *  project-scoped-methods.ts lists, each checked against these repos at admission. */
export type ProjectScope = {
  repoIds: readonly string[]
  /** The repos the pairing reaches now (re-read from its row; empty once revoked), or null once it
   *  was widened to full access. Streams check it before every event. */
  current: () => readonly string[] | null
}

export type RpcCallerScope =
  | { kind: 'owner' }
  /** Delegated phones inherit at most their paired desktop's scope, which never includes pairing-admin. */
  | { kind: 'mobile'; delegated?: boolean; projects?: ProjectScope }
  | {
      kind: 'runtime-paired'
      grants: readonly RuntimeDeviceGrant[]
      projects?: ProjectScope
      browser?: true
      /** Test-only: a desktop paired over Relay keeps its own Relay credential, as a phone does. */
      relayCredentialSelf?: true
    }
  /** A teammate the owner shared one bot with, by the share row their device key signed in as. */
  | BotShareCallerScope

export type BotShareCallerScope = {
  kind: 'bot-share'
  botId: string
  accountId: string
  /** Their Orca works in the agent's workspaces (`bots.share-workspaces.v1`): every method as
   *  teammate-method-classes.json classifies it, each list kept to the agent's workspaces. */
  workspaceTier?: true
  /** A view of this teammate's workspace (teammate-view-caller.ts): calls land in their list, but
   *  the viewer acts: the host's own window, or another teammate's connection. */
  viewedBy?: 'owner' | { accountId: string }
  /** This teammate's view of the owner's own workspace in the agent's Home: its tab writes land in
   *  the host's list, as in a worker workspace, the teammate acting. */
  viewsOwnerList?: true
}

export const OWNER_RPC_CALLER_SCOPE: RpcCallerScope = { kind: 'owner' }

// Remote UI needs settings/accounts/skills/SSH/updates; workspace already runs host-user commands (rpc-method-permission.ts).
// Desktop control requires pairing-time grant; pairing admin is never granted.
const RUNTIME_PAIRED_STANDARD: ReadonlySet<RpcMethodPermission> = new Set([
  'workspace',
  'settings-write',
  'accounts-admin',
  'skills-admin',
  'host-admin',
  'device-self'
])

// A Relay client's calls for its own Relay credential (installed and renewed through this host).
const RELAY_CREDENTIAL_SELF_METHODS: ReadonlySet<string> = new Set([
  'pairing.getEndpoints',
  'pairing.provisionRelay'
])

/** Mobile checks unknown methods by name because older phones interpret forbidden as unsupported; other callers retain method_not_found. */
export function denyRpcMethodForCaller(
  scope: RpcCallerScope,
  methodName: string,
  permission: RpcMethodPermission | undefined,
  share: RpcMethodShare | undefined
): string | null {
  // Deny by default: a project-scoped pairing reaches only the listed methods, whatever its other grants.
  if (projectScopeOf(scope)) {
    return projectScopedMethodRule(methodName) ? null : projectScopedMethodDenial(methodName)
  }
  if (scope.kind === 'mobile') {
    if (!MOBILE_RPC_METHOD_ALLOWLIST.has(methodName)) {
      return `Method '${methodName}' is not available to mobile clients`
    }
    return scope.delegated && permission === 'pairing-admin'
      ? `Method '${methodName}' is not available to a phone connected through a paired desktop`
      : null
  }
  if (scope.kind === 'bot-share') {
    // The workspace tier admits by its one table; a chats-only teammate by each method's share rule.
    const allowed = scope.workspaceTier
      ? teammateMethodClass(methodName) !== 'refused'
      : share !== undefined && share !== 'not-shared'
    return allowed ? null : `Method '${methodName}' is not available to a shared agent's teammates`
  }
  if (scope.kind === 'owner' || permission === undefined) {
    return null
  }
  if (scope.relayCredentialSelf && RELAY_CREDENTIAL_SELF_METHODS.has(methodName)) {
    return null
  }
  return !RUNTIME_PAIRED_STANDARD.has(permission) &&
    !scope.grants.some((grant) => grant === permission)
    ? `Method '${methodName}' needs the '${permission}' permission, which this paired client was not granted when it paired.`
    : null
}

export function projectScopeOf(scope: RpcCallerScope | undefined): ProjectScope | null {
  return (scope?.kind === 'mobile' || scope?.kind === 'runtime-paired') && scope.projects
    ? scope.projects
    : null
}
