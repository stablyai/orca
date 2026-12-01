import type {
  PermissionMode,
  Query,
  SDKControlInterruptResponse
} from '@anthropic-ai/claude-agent-sdk'
import {
  claudeQueryAsyncCanceller,
  claudeQuerySessionRenamer,
  claudeQuerySettingsReader
} from './claude-agent-sdk-query-extensions'
import {
  createClaudeMcpControls,
  type ClaudeMcpAuthentication,
  type ClaudeMcpControls
} from './claude-agent-sdk-mcp-controls'
import {
  CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS,
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError,
  QUERY_CLOSED_MESSAGE,
  invokeClaudeQueryControl,
  isClaudeQueryClosed,
  runClaudeControl,
  type ClaudeControlOptions,
  type ClaudeControlQuery
} from './claude-control-request-runner'

export {
  CLAUDE_DEFAULT_REQUEST_TIMEOUT_MS,
  ClaudeControlRequestError,
  ClaudeControlRequestTimeoutError,
  QUERY_CLOSED_MESSAGE,
  invokeClaudeQueryControl,
  isClaudeQueryClosed,
  runClaudeControl
}
export type {
  ClaudeControlOptions,
  ClaudeControlQuery,
  ClaudeMcpAuthentication,
  ClaudeMcpControls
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
  /** Stops or restarts the CLI generating prompt suggestions; a new process starts unpaused. */
  setPromptSuggestionsPaused?: (paused: boolean, options?: ClaudeControlOptions) => Promise<void>
}

/** Checked inside the queued SDK call, behind any write ahead of it: a request whose owner was
 *  revoked meanwhile never reaches Claude. */
export const setClaudePermissionMode =
  (query: Pick<ClaudeControlQuery, 'setPermissionMode'>) =>
  (mode: PermissionMode, options?: ClaudeControlOptions): Promise<void> =>
    runClaudeControl(
      'set_permission_mode',
      (signal) =>
        options?.admits?.() === false
          ? Promise.reject(new ClaudeControlRequestError('set_permission_mode', 'withheld'))
          : invokeClaudeQueryControl(query, signal, () => query.setPermissionMode(mode)),
      options?.timeoutMs,
      options?.signal
    ).then(() => {})

type InterruptingQuery = {
  interrupt: (options?: {
    cancelQueued?: boolean
  }) => Promise<SDKControlInterruptResponse | undefined>
}

export function createClaudeControlSurface(query: ClaudeControlQuery): ClaudeControlSurface {
  return {
    mcp: createClaudeMcpControls(query),
    interrupt: (options) =>
      runClaudeControl(
        'interrupt',
        (signal) =>
          invokeClaudeQueryControl(query, signal, () =>
            (query as unknown as InterruptingQuery).interrupt(
              options?.cancelQueued ? { cancelQueued: true } : undefined
            )
          ),
        options?.timeoutMs,
        options?.signal
      ),
    cancelAsyncMessage: (uuid, options) => {
      const cancel = claudeQueryAsyncCanceller(query)
      return cancel
        ? runClaudeControl(
            'cancel_async_message',
            (signal) => invokeClaudeQueryControl(query, signal, () => cancel(uuid)),
            options?.timeoutMs,
            options?.signal
          ).then((cancelled) => cancelled === true)
        : Promise.resolve(false)
    },
    setModel: (model, options) =>
      runClaudeControl(
        'set_model',
        (signal) => invokeClaudeQueryControl(query, signal, () => query.setModel(model)),
        options?.timeoutMs,
        options?.signal
      ).then(() => {}),
    setPermissionMode: setClaudePermissionMode(query),
    applyFlagSettings: (settings, options) =>
      runClaudeControl(
        'apply_flag_settings',
        (signal) =>
          invokeClaudeQueryControl(query, signal, () => query.applyFlagSettings(settings)),
        options?.timeoutMs,
        options?.signal
      ).then(() => {}),
    stopTask: (taskId, options) =>
      runClaudeControl(
        'stop_task',
        (signal) => invokeClaudeQueryControl(query, signal, () => query.stopTask(taskId)),
        options?.timeoutMs,
        options?.signal
      ).then(() => {}),
    backgroundTask: (toolUseId, options) =>
      runClaudeControl(
        'background_tasks',
        (signal) =>
          invokeClaudeQueryControl(query, signal, () => query.backgroundTasks(toolUseId)),
        options?.timeoutMs,
        options?.signal
      ),
    supportedModels: (options) =>
      runClaudeControl(
        'list_models',
        (signal) => invokeClaudeQueryControl(query, signal, () => query.supportedModels()),
        options?.timeoutMs,
        options?.signal
      ),
    mcpServerStatus: () =>
      runClaudeControl('mcp_status', (signal) =>
        invokeClaudeQueryControl(query, signal, () => query.mcpServerStatus())
      ),
    initializationResult: () =>
      runClaudeControl('initialize', () => query.initializationResult(), null),
    getContextUsage: (options) =>
      runClaudeControl(
        'get_context_usage',
        // 'full' makes one token-count API call per category on each fresh CLI; CLIs before 2.1.257 ignore detail.
        (signal) =>
          invokeClaudeQueryControl(query, signal, () =>
            query.getContextUsage({ detail: 'summary' })
          ),
        options?.timeoutMs,
        options?.signal
      ),
    renameSession: (title, sessionId, options) => {
      const rename = claudeQuerySessionRenamer(query)
      return rename
        ? runClaudeControl(
            'rename_session',
            (signal) =>
              invokeClaudeQueryControl(query, signal, () =>
                Promise.resolve(rename(title, sessionId))
              ),
            options?.timeoutMs,
            options?.signal
          ).then(() => {})
        : Promise.reject(
            new ClaudeControlRequestError(
              'rename_session',
              'this SDK exposes no rename_session request'
            )
          )
    },
    setPromptSuggestionsPaused: (paused, options) => {
      // Sends `set_prompt_suggestions_paused` but is absent from Query's declaration.
      const pause = 'setPromptSuggestionsPaused' in query ? query.setPromptSuggestionsPaused : null
      return typeof pause === 'function'
        ? runClaudeControl(
            'set_prompt_suggestions_paused',
            (signal) =>
              invokeClaudeQueryControl(query, signal, () =>
                Promise.resolve(pause.call(query, paused))
              ),
            options?.timeoutMs,
            options?.signal
          ).then(() => {})
        : Promise.reject(
            new ClaudeControlRequestError(
              'set_prompt_suggestions_paused',
              'this SDK exposes no set_prompt_suggestions_paused request'
            )
          )
    },
    getSettings: (options) => {
      const read = claudeQuerySettingsReader(query)
      return read
        ? runClaudeControl(
            'get_settings',
            (signal) => invokeClaudeQueryControl(query, signal, read),
            options?.timeoutMs,
            options?.signal
          )
        : Promise.reject(
            new ClaudeControlRequestError(
              'get_settings',
              'this SDK exposes no get_settings request'
            )
          )
    }
  }
}
