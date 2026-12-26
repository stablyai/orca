import type { MobileRpcMethodRoute } from '../server/runtime-rpc-mobile-method-routing'

/** Which host answers a phone's call; `refused` keeps the method from phones. */
export type RpcPhoneAccess = MobileRpcMethodRoute | 'refused'

/** When a teammate's call stays off the host's own window; teammate-rules.ts has each check. */
export type HostWindowCondition =
  | 'activatesOnlyForCaller'
  | 'callerNavigation'
  | 'clientPlacement'
  | 'ownClientPage'
  | 'unfocusedInOwnList'
  | 'namedTerminal'
  | 'ownOrShownHostPage'

/** What a workspace teammate may do with a method. teammate-rules.ts explains each value. */
export type RpcTeammateAccess =
  | 'refused'
  | {
      readonly class: 'scoped' | 'filtered' | 'own'
      /** What it does to the host's own window: nothing, or nothing only under a condition. */
      readonly hostWindow: 'none' | HostWindowCondition
      /** Set when it writes the tab list of the workspace it names: the host's, or the caller's own. */
      readonly homeTabs?: 'hostList' | 'ownWorkspace'
    }

/** Who besides the owner and paired computers may call a method; see `permission` and `share` for those. */
export type RpcMethodCallers = {
  readonly phone: RpcPhoneAccess
  readonly teammate: RpcTeammateAccess
}

/** Domains whose phone and teammate access is still kept in hand-written lists: the phone routing
 *  table and teammate-method-classes.json. Every other domain sets `callers` on each method. To move
 *  one, see "Adding an RPC method" in docs/ARCHITECTURE.md. Never add a domain here. */
export const RPC_DOMAINS_LISTED_BY_HAND = [
  'accounts',
  'agent',
  'agentActivity',
  'agentCliUpdate',
  'agentHooks',
  'agentSession',
  'agentSessionAttachment',
  'agentTeams',
  'aiVault',
  'artifacts',
  'automation',
  'botShare',
  'bots',
  'browser',
  'clientWrite',
  'clipboard',
  'computer',
  'connector',
  'desktop',
  'desktopBrowserBridge',
  'diagnostics',
  'emulator',
  'environment',
  'files',
  'folderWorkspace',
  'google',
  'host',
  'jira',
  'layout',
  'linear',
  'linkPreview',
  'managedRuntime',
  'managedServer',
  'markdown',
  'mcpServers',
  'mobileRelay',
  'mobileWeb',
  'nativeChat',
  'network',
  'notifications',
  'orcaAccount',
  'orcad',
  'orchestration',
  'pairedServerAsks',
  'pairing',
  'plugins',
  'preflight',
  'project',
  'projectGroup',
  'projectHostSetup',
  'reference',
  'repo',
  'runtime',
  'runtimeEnvironment',
  'session',
  'settings',
  'sharedBots',
  'sidebarInputs',
  'sidebarSession',
  'skills',
  'speech',
  'ssh',
  'stats',
  'status',
  'terminal',
  'terminalDaemon',
  'ui',
  'updater',
  'usage',
  'webhooks',
  'window',
  'workspaceCleanup',
  'workspacePorts',
  'workspaceSpace'
] as const
export type RpcMethodListedByHand = `${(typeof RPC_DOMAINS_LISTED_BY_HAND)[number]}.${string}`

/** Makes a method definition declare its callers, unless its domain is still listed by hand. A name
 *  only known at run time passes here; generate:rpc-params-catalog fails for it instead. */
export type DeclaresCallers<TName extends string> = string extends TName
  ? { readonly callers?: RpcMethodCallers }
  : TName extends RpcMethodListedByHand
    ? { readonly callers?: never }
    : { readonly callers: RpcMethodCallers }
