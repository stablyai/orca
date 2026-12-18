import type {
  McpServerStatus,
  PermissionMode,
  Query,
  SDKControlInterruptResponse
} from '@anthropic-ai/claude-agent-sdk'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import * as claudeRemoteControl from './claude-remote-control-request'
import * as appControls from './claude-agent-sdk-mcp-app-controls'
import type { RunControl } from './claude-agent-sdk-mcp-app-controls'

export class ClaudeControlRequestError extends Error {
  constructor(
    readonly subtype: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ClaudeControlRequestError'
  }
}

export const CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** A timeout leaves the request outcome unknown; the CLI may still apply it. */
export class ClaudeControlRequestTimeoutError extends Error {
  constructor(readonly subtype: string) {
    super(`claude ${subtype} request timed out`)
    this.name = 'ClaudeControlRequestTimeoutError'
  }
}

// Exact SDK error used to distinguish query closure from CLI rejection.
export const QUERY_CLOSED_MESSAGE = 'Query closed before response received'

/** What the control surface asks of a query: the SDK's own, or a kept agent's over the relay. */
export type ClaudeControlQuery = Pick<
  Query,
  | 'setModel'
  | 'setPermissionMode'
  | 'applyFlagSettings'
  | 'stopTask'
  | 'backgroundTasks'
  | 'supportedModels'
  | 'mcpServerStatus'
  | 'initializationResult'
  | 'getContextUsage'
  | 'reconnectMcpServer'
  | 'toggleMcpServer'
> & {
  /** Relay queries bind the deadline to the response waiter itself. */
  withControlRequestTimeout?: (timeoutMs: number) => ClaudeControlQuery
}

export function isClaudeQueryClosed(error: unknown): boolean {
  return error instanceof Error && error.message === QUERY_CLOSED_MESSAGE
}

/** Timeouts, closed queries, and tagged transport failures carry no CLI answer. */
export function claudeLeftUnanswered(error: unknown): boolean {
  const cause: unknown = error instanceof ClaudeControlRequestError ? error.cause : error
  return (
    error instanceof ClaudeControlRequestTimeoutError ||
    isClaudeQueryClosed(error) ||
    (cause instanceof Error && 'errorClass' in cause && typeof cause.errorClass === 'string')
  )
}

// The SDK implements getSettings but omits it from Query's declaration.
type ClaudeQuerySettingsReader = { getSettings?: () => Promise<unknown> }

export function claudeQuerySettingsReader(
  query: ClaudeControlQuery
): (() => Promise<unknown>) | null {
  const reader = (query as unknown as ClaudeQuerySettingsReader).getSettings
  return typeof reader === 'function' ? reader.bind(query) : null
}

// cancelAsyncMessage exists at runtime but is absent from Query's declaration.
type ClaudeQueryAsyncCanceller = { cancelAsyncMessage?: (uuid: string) => Promise<unknown> }

export function claudeQueryAsyncCanceller(
  query: ClaudeControlQuery
): ((uuid: string) => Promise<unknown>) | null {
  const cancel = (query as unknown as ClaudeQueryAsyncCanceller).cancelAsyncMessage
  return typeof cancel === 'function' ? cancel.bind(query) : null
}

// renameSession sends `rename_session` with source 'host' (the CLI's user rename) but is absent
// from Query's declaration.
export function claudeQuerySessionRenamer(
  query: ClaudeControlQuery
): ((title: string, sessionId: string) => unknown) | null {
  const rename = 'renameSession' in query ? query.renameSession : null
  return typeof rename === 'function'
    ? (title, sessionId): unknown => rename.call(query, title, sessionId)
    : null
}

export type ClaudeControlOptions = { timeoutMs?: number }

// Orca owns the deadline; null disables it. Query closure remains a transport failure.
export function runClaudeControl<T>(
  subtype: string,
  run: () => Promise<T>,
  timeoutMs: number | null = CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const request = Promise.resolve()
    .then(run)
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (
        error instanceof ClaudeControlRequestError ||
        error instanceof ClaudeControlRequestTimeoutError ||
        message === QUERY_CLOSED_MESSAGE
      ) {
        throw error
      }
      // SDK tags only its own transport failures; untagged errors carry Claude's answer for Details.
      const answered = error instanceof Error && !claudeLeftUnanswered(error)
      throw withProviderDiagnostic(
        new ClaudeControlRequestError(subtype, message, { cause: error }),
        answered ? providerDiagnostic(message, 'log') : undefined
      )
    })
  if (timeoutMs === null) {
    return request
  }
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ClaudeControlRequestTimeoutError(subtype)), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([request, deadline]).finally(() => clearTimeout(timer))
}

export type ClaudeMcpAuthentication = {
  authUrl?: string
  /** True when the CLI listens for the browser's redirect and finishes sign-in itself. */
  callbackExpected?: boolean
}

export type ClaudeMcpControls = appControls.ClaudeMcpAppControls & {
  status: () => Promise<McpServerStatus[]>
  /** Waits for the server to connect. */
  reconnect: (name: string) => Promise<void>
  /** Persists like the TUI's toggle. */
  toggle: (name: string, enabled: boolean) => Promise<void>
  authenticate: (name: string) => Promise<ClaudeMcpAuthentication>
  /** Exchanges the code but leaves the server needing a reconnect. */
  submitOAuthCallbackUrl: (name: string, callbackUrl: string) => Promise<void>
}

/** mcp_authenticate's reply; only the fields the panel acts on. */
function readClaudeMcpAuthentication(reply: unknown): ClaudeMcpAuthentication {
  if (typeof reply !== 'object' || reply === null) {
    return {}
  }
  const authUrl = 'authUrl' in reply ? reply.authUrl : undefined
  const callbackExpected = 'callbackExpected' in reply ? reply.callbackExpected : undefined
  return {
    ...(typeof authUrl === 'string' ? { authUrl } : {}),
    ...(typeof callbackExpected === 'boolean' ? { callbackExpected } : {})
  }
}

// mcpAuthenticate and mcpSubmitOAuthCallbackUrl exist at runtime but are absent from Query's
// declaration.
function claudeQueryMcpAuthenticator(
  query: ClaudeControlQuery
): ((name: string) => unknown) | null {
  const authenticate = 'mcpAuthenticate' in query ? query.mcpAuthenticate : null
  return typeof authenticate === 'function'
    ? (name): unknown => authenticate.call(query, name)
    : null
}

function claudeQueryMcpCallbackSubmitter(
  query: ClaudeControlQuery
): ((name: string, callbackUrl: string) => unknown) | null {
  const submit = 'mcpSubmitOAuthCallbackUrl' in query ? query.mcpSubmitOAuthCallbackUrl : null
  return typeof submit === 'function'
    ? (name, callbackUrl): unknown => submit.call(query, name, callbackUrl)
    : null
}

const missingClaudeControl = (subtype: string): Promise<never> =>
  Promise.reject(new ClaudeControlRequestError(subtype, `this SDK exposes no ${subtype} request`))

function createClaudeMcpControls(run: RunControl): ClaudeMcpControls {
  return {
    ...appControls.createClaudeMcpAppControls(run, missingClaudeControl),
    status: () => run('mcp_status', (query) => query.mcpServerStatus(), 15_000),
    reconnect: (name) => run('mcp_reconnect', (query) => query.reconnectMcpServer(name), 30_000),
    toggle: (name, enabled) =>
      run('mcp_toggle', (query) => query.toggleMcpServer(name, enabled), 30_000),
    authenticate: (name) =>
      run(
        'mcp_authenticate',
        (query) => {
          const authenticate = claudeQueryMcpAuthenticator(query)
          return authenticate
            ? Promise.resolve(authenticate(name))
            : missingClaudeControl('mcp_authenticate')
        },
        15_000
      ).then(readClaudeMcpAuthentication),
    // The token exchange happens inside this request.
    submitOAuthCallbackUrl: (name, callbackUrl) =>
      run(
        'mcp_oauth_callback_url',
        (query) => {
          const submitCallback = claudeQueryMcpCallbackSubmitter(query)
          return submitCallback
            ? Promise.resolve(submitCallback(name, callbackUrl))
            : missingClaudeControl('mcp_oauth_callback_url')
        },
        30_000
      ).then(() => {})
  }
}

export type ClaudeControlSurface = {
  interrupt: (
    options?: ClaudeControlOptions & { cancelQueued?: boolean }
  ) => Promise<SDKControlInterruptResponse | undefined>
  /** True only when the CLI confirms it withdrew that message before it ran. */
  cancelAsyncMessage: (uuid: string, options?: ClaudeControlOptions) => Promise<boolean>
  setModel: (model: string | undefined, options?: ClaudeControlOptions) => Promise<void>
  setPermissionMode: (mode: PermissionMode, options?: ClaudeControlOptions) => Promise<void>
  applyFlagSettings: (
    settings: Parameters<Query['applyFlagSettings']>[0],
    options?: ClaudeControlOptions
  ) => Promise<void>
  stopTask: (taskId: string, options?: ClaudeControlOptions) => Promise<void>
  /** The blocking subagent or command started by `toolUseId` returns at once and keeps running. */
  backgroundTask: (toolUseId: string, options?: ClaudeControlOptions) => Promise<boolean>
  supportedModels: (options?: ClaudeControlOptions) => Promise<unknown[]>
  mcpServerStatus: () => ReturnType<Query['mcpServerStatus']>
  /** Initialization is untimed; child exit closes the query. */
  initializationResult: () => Promise<unknown>
  getSettings: (options?: ClaudeControlOptions) => Promise<unknown>
  /** The `/context` breakdown; older CLIs reject the request and the caller shows nothing. */
  getContextUsage: (options?: ClaudeControlOptions) => Promise<unknown>
  /** Names `sessionId` as the user's rename; refused once the CLI has moved to another session. */
  renameSession: (title: string, sessionId: string, options?: ClaudeControlOptions) => Promise<void>
  /** The `/mcp` panel's requests; test connections leave it out. */
  mcp?: ClaudeMcpControls
  /** Connects or disconnects this session's Remote Control (claude.ai/code and the Claude apps);
   * test connections leave it out. */
  remoteControl?: claudeRemoteControl.ClaudeRemoteControlRequest
  /** Stops or restarts the CLI generating prompt suggestions; a new process starts unpaused. */
  setPromptSuggestionsPaused?: (paused: boolean, options?: ClaudeControlOptions) => Promise<void>
}

type InterruptingQuery = {
  interrupt: (options?: {
    cancelQueued?: boolean
  }) => Promise<SDKControlInterruptResponse | undefined>
}

export function createClaudeControlSurface(query: ClaudeControlQuery): ClaudeControlSurface {
  const run: RunControl = (subtype, invoke, timeoutMs = CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS) => {
    const timedQuery = timeoutMs === null ? undefined : query.withControlRequestTimeout?.(timeoutMs)
    return runClaudeControl(
      subtype,
      () => invoke(timedQuery ?? query),
      timedQuery ? null : timeoutMs
    )
  }
  return {
    mcp: createClaudeMcpControls(run),
    interrupt: (options) =>
      run(
        'interrupt',
        (query) =>
          (query as unknown as InterruptingQuery).interrupt(
            options?.cancelQueued ? { cancelQueued: true } : undefined
          ),
        options?.timeoutMs
      ),
    cancelAsyncMessage: (uuid, options) =>
      run(
        'cancel_async_message',
        (query) => claudeQueryAsyncCanceller(query)?.(uuid) ?? Promise.resolve(false),
        options?.timeoutMs
      ).then((cancelled) => cancelled === true),
    setModel: (model, options) =>
      run('set_model', (query) => query.setModel(model), options?.timeoutMs).then(() => {}),
    setPermissionMode: (mode, options) =>
      run('set_permission_mode', (query) => query.setPermissionMode(mode), options?.timeoutMs).then(
        () => {}
      ),
    applyFlagSettings: (settings, options) =>
      run(
        'apply_flag_settings',
        (query) => query.applyFlagSettings(settings),
        options?.timeoutMs
      ).then(() => {}),
    stopTask: (taskId, options) =>
      run('stop_task', (query) => query.stopTask(taskId), options?.timeoutMs).then(() => {}),
    backgroundTask: (toolUseId, options) =>
      run('background_tasks', (query) => query.backgroundTasks(toolUseId), options?.timeoutMs),
    supportedModels: (options) =>
      run('list_models', (query) => query.supportedModels(), options?.timeoutMs),
    mcpServerStatus: () => run('mcp_status', (query) => query.mcpServerStatus()),
    initializationResult: () => run('initialize', (query) => query.initializationResult(), null),
    getContextUsage: (options) =>
      run(
        'get_context_usage',
        // 'full' makes one token-count API call per category on each fresh CLI; CLIs before 2.1.257 ignore detail.
        (query) => query.getContextUsage({ detail: 'summary' }),
        options?.timeoutMs
      ),
    renameSession: (title, sessionId, options) =>
      run(
        'rename_session',
        (query) => {
          const rename = claudeQuerySessionRenamer(query)
          return rename
            ? Promise.resolve(rename(title, sessionId))
            : missingClaudeControl('rename_session')
        },
        options?.timeoutMs
      ).then(() => {}),
    setPromptSuggestionsPaused: (paused, options) =>
      run(
        'set_prompt_suggestions_paused',
        (query) => {
          // Sends `set_prompt_suggestions_paused` but is absent from Query's declaration.
          const pause =
            'setPromptSuggestionsPaused' in query ? query.setPromptSuggestionsPaused : null
          return typeof pause === 'function'
            ? Promise.resolve(pause.call(query, paused))
            : missingClaudeControl('set_prompt_suggestions_paused')
        },
        options?.timeoutMs
      ).then(() => {}),
    getSettings: (options) =>
      run(
        'get_settings',
        (query) => {
          const read = claudeQuerySettingsReader(query)
          return read ? read() : missingClaudeControl('get_settings')
        },
        options?.timeoutMs
      ),
    remoteControl: claudeRemoteControl.createRequest(run, missingClaudeControl)
  }
}
