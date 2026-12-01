import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import {
  ClaudeControlRequestError,
  invokeClaudeQueryControl,
  runClaudeControl,
  type ClaudeControlQuery
} from './claude-control-request-runner'

export type ClaudeMcpAuthentication = {
  authUrl?: string
  /** True when the CLI listens for the browser's redirect and finishes sign-in itself. */
  callbackExpected?: boolean
}

export type ClaudeMcpControls = {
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

export function createClaudeMcpControls(query: ClaudeControlQuery): ClaudeMcpControls {
  const authenticate = claudeQueryMcpAuthenticator(query)
  const submitCallback = claudeQueryMcpCallbackSubmitter(query)
  return {
    status: () =>
      runClaudeControl(
        'mcp_status',
        (signal) => invokeClaudeQueryControl(query, signal, () => query.mcpServerStatus()),
        15_000
      ),
    reconnect: (name) =>
      runClaudeControl(
        'mcp_reconnect',
        (signal) => invokeClaudeQueryControl(query, signal, () => query.reconnectMcpServer(name)),
        30_000
      ),
    toggle: (name, enabled) =>
      runClaudeControl(
        'mcp_toggle',
        (signal) =>
          invokeClaudeQueryControl(query, signal, () => query.toggleMcpServer(name, enabled)),
        30_000
      ),
    authenticate: (name) =>
      runClaudeControl(
        'mcp_authenticate',
        (signal) =>
          authenticate
            ? invokeClaudeQueryControl(query, signal, () => Promise.resolve(authenticate(name)))
            : missingClaudeControl('mcp_authenticate'),
        15_000
      ).then(readClaudeMcpAuthentication),
    // The token exchange happens inside this request.
    submitOAuthCallbackUrl: (name, callbackUrl) =>
      runClaudeControl(
        'mcp_oauth_callback_url',
        (signal) =>
          submitCallback
            ? invokeClaudeQueryControl(query, signal, () =>
                Promise.resolve(submitCallback(name, callbackUrl))
              )
            : missingClaudeControl('mcp_oauth_callback_url'),
        30_000
      ).then(() => {})
  }
}
