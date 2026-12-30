import type { PluginCapabilityKind } from '../../../../shared/plugins/capabilities/plugin-capabilities'
import type { PluginEventName } from '../../../../shared/plugins/manifest/plugin-manifest'
import type { PluginHookName } from '../../../../shared/plugins/contributions/plugin-hook-contribution'
import type { PluginTaskSourceOperation } from '../../../../shared/plugins/tasks/plugin-task-source'
import type {
  PluginErrorCode,
  PluginHostCallOutcome
} from '../../../../shared/plugins/frames/plugin-protocol'
import type {
  PluginDataChanged,
  PluginPanelCaller,
  PluginWorkerPanelPost
} from '../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import type { ChatSignedIn } from '#shared/plugins/workers/plugin-chat-sign-in-protocol'
import type { PluginChatConnection, PluginChatConnectInput } from './plugin-worker-chat-connections'
import type { PluginChatSignInInput } from './plugin-worker-chat-sign-ins'

/** A worker answer that failed, with the code the worker (or the host) gave. */
export type PluginWorkerRequestError = Error & { code: PluginErrorCode }

export type PluginWorkerPanelRequest = {
  name: string
  input: unknown
  panel: PluginPanelCaller
  timeoutMs: number
  signal?: AbortSignal
}

export type PluginWorkerLogSink = (level: 'info' | 'warn' | 'error', line: string) => void

/** `signal` aborts once the worker cancels the call or goes away. */
export type PluginWorkerHostCallExecutor = (
  method: string,
  params: unknown,
  signal?: AbortSignal
) => Promise<PluginHostCallOutcome>

export type PluginWorkerChatHandle = {
  /** Chat app ids the worker registered on activate. */
  apps: readonly string[]
  /** Those of them whose plugin signs a person in with more than fields. */
  signIns: readonly string[]
  signIn(input: PluginChatSignInInput): Promise<ChatSignedIn>
  connect(input: PluginChatConnectInput): Promise<PluginChatConnection>
  /** Starts no post until the result is called; resolves once those under way have their answer.
   *  Messages are still taken. */
  holdPosts(): Promise<() => void>
}

export type PluginWorkerHandle = {
  /** Command ids the worker registered on activate (⊆ manifest commands). */
  commands: readonly string[]
  /** `orca.chat`; only for a worker that holds a connection. */
  chat?: PluginWorkerChatHandle
  invokeCommand(commandId: string, args?: unknown): Promise<unknown>
  /** Task source ids the worker registered on activate (⊆ manifest taskSources); absent means none. */
  taskSources?: readonly string[]
  /** Raw worker result; callers validate it against the operation's schema. */
  invokeTaskSource?(
    sourceId: string,
    operation: PluginTaskSourceOperation,
    params: unknown
  ): Promise<unknown>
  deliverEvent(event: PluginEventName, payload: unknown): void
  /** A panel's `plugin.request`; rejects with a {@link PluginWorkerRequestError}. */
  requestFromPanel(request: PluginWorkerPanelRequest): Promise<unknown>
  /** One hook's handlers; resolves with the worker's raw decision, which the host validates. */
  runHook(event: PluginHookName, payload: unknown, timeoutMs: number): Promise<unknown>
  /** Fire-and-forget: the worker's `storage`/`settings` `onDidChange` listeners. */
  notifyDataChanged(change: PluginDataChanged): void
  /** Last completed work timestamp, in milliseconds, for idle reaping. */
  lastActivityAt(): number
  inFlightCount(): number
  /** Asks the worker to close, then ends it; `closeWithinMs` can only shorten its
   *  usual time, also for a close already under way. */
  dispose(closeWithinMs?: number): Promise<void>
  kill(): void
  onExit(callback: (code: number | null) => void): void
}

export type StartPluginWorkerOptions = {
  pluginId: string
  rootDir: string
  mainEntry: string
  /** Caller-resolved compiled entry path. */
  entryPath: string
  grantedCapabilities: readonly PluginCapabilityKind[]
  /** A development plugin, whose `host.has` also answers for proposed methods. */
  allowProposed?: boolean
  /** Gets `orca.chat` and longer to close, and takes the processes it started with it. */
  holdsConnection?: boolean
  executeHostCall: PluginWorkerHostCallExecutor
  /** `orca.panels.post` from this worker, already shape-checked. */
  onPanelPost?: (post: PluginWorkerPanelPost) => void
  log: PluginWorkerLogSink
  readyTimeoutMs?: number
  invokeTimeoutMs?: number
  taskSourceTimeoutMs?: number
  eventTimeoutMs?: number
  signal?: AbortSignal
}
