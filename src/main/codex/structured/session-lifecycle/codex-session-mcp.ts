import {
  agentSessionMcpFailureMessage,
  agentSessionMcpWebUrl,
  type AgentSessionMcpResult,
  type AgentSessionMcpServer
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { hostCopyEnglish } from '../../../../shared/host-copy/host-copy'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  CODEX_MCP_RPC_TIMEOUT_MS,
  CODEX_MCP_TOML_KEY,
  isRecord,
  listCodexMcpServers,
  type CodexMcpRequest
} from './codex-mcp-server-status'
import { codexMirrorSourceDeclaring, writeCodexMcpEnabled } from './codex-mcp-enabled-write'
import {
  deliverCodexMcpCallback,
  matchingCodexMcpCallback,
  readRedirectUri
} from './codex-mcp-sign-in-callback'
import {
  runCodexProviderAppServer,
  type CodexProviderInvocationDeps
} from './codex-provider-session-rename'
import type { CodexSession } from './codex-structured-session-state'

const COLD_MCP_TIMEOUT_MS = 60_000
// Codex's own default login window; its callback listener closes after it.
const SIGN_IN_WINDOW_SECONDS = 300
// Codex's own server-name rule (codex-mcp validate_mcp_server_name).
const SERVER_NAME = /^[\w:@/.-]+$/
const MISMATCH = "That address doesn't match the sign-in in progress."

type PendingSignIn = {
  server: string
  redirectUri: string | null
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

export type CodexSessionMcpManager = NonNullable<StructuredAgentSessionAdapter['manageMcp']> & {
  forget: (sessionId: string) => void
}

type CodexLogin = { authorizationUrl: string }

function savedToggle(profile: 'chat' | 'source', error?: unknown): AgentSessionMcpResult {
  const code = profile === 'chat' ? 'mcpSettingSaved' : 'mcpSourceSettingSaved'
  const detail = agentSessionMcpFailureMessage(error) ?? ''
  return {
    status: 'failed',
    ...(profile === 'chat' ? { settingSaved: true } : {}),
    saveNotice: { code, detail },
    message: agentSessionMcpFailureMessage(hostCopyEnglish(code, { detail }))
  }
}

/** The `/mcp` panel's reads and actions: on the chat's own app-server while it runs, otherwise on
 *  a short-lived one launched as the chat is, without resuming the thread. */
export function manageCodexSessionMcp(
  sessions: Map<string, CodexSession>,
  readInvocation: () => CodexProviderInvocationDeps | undefined,
  isStarting: (sessionId: string) => boolean = () => false
): CodexSessionMcpManager {
  const signIns = new Map<string, PendingSignIn>()
  const clearSignIn = (sessionId: string): void => {
    const existing = signIns.get(sessionId)
    if (!existing) {
      return
    }
    clearTimeout(existing.timer)
    signIns.delete(sessionId)
  }
  const pruneExpiredSignIns = (now: number): void => {
    for (const [sessionId, pending] of signIns) {
      if (pending.expiresAt <= now) {
        clearSignIn(sessionId)
      }
    }
  }
  const invocationFor = (): CodexProviderInvocationDeps => {
    const invocation = readInvocation()
    if (!invocation) {
      throw new Error('Codex MCP invocation is not configured')
    }
    return invocation
  }

  const cold = <T>(
    record: AgentSessionRecord,
    body: (request: CodexMcpRequest, cwd: string | null) => Promise<T>,
    writeHome?: string
  ): Promise<T> => {
    const codexHome = writeHome ?? requireLegacyAgentSessionAccountHome(record.accountHome).path
    const allowAccountOnly = writeHome !== undefined && record.launchDirectory !== undefined
    return withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(codexHome), () =>
      runCodexProviderAppServer(
        record,
        invocationFor(),
        {
          timeoutMs: COLD_MCP_TIMEOUT_MS,
          experimentalApi: true,
          codexHome,
          workspaceOptional: allowAccountOnly
        },
        (rpc, { workspaceCwd }) => {
          if (!workspaceCwd && !allowAccountOnly) {
            throw new Error("The chat's folder is unavailable. Try again when it is accessible.")
          }
          return body(rpc.request, workspaceCwd)
        }
      )
    )
  }

  const list = (
    record: AgentSessionRecord,
    live: CodexSession | null
  ): Promise<AgentSessionMcpServer[]> => (live ? listLive(live) : cold(record, listCold))

  const toggle = async (
    record: AgentSessionRecord,
    live: CodexSession | null,
    server: string,
    enabled: boolean
  ): Promise<AgentSessionMcpResult> => {
    const codexHome =
      live?.codexHome ?? requireLegacyAgentSessionAccountHome(record.accountHome).path
    const source = codexMirrorSourceDeclaring(codexHome, server)
    let saved: 'source' | 'chat' | undefined
    const save = async (request: CodexMcpRequest, profile: 'source' | 'chat' = 'chat') => {
      await writeCodexMcpEnabled(request, server, enabled)
      saved = profile
    }
    try {
      if (source) {
        await cold(record, (request) => save(request, 'source'), source)
      }
      if (live) {
        await save(liveRequest(live))
        return ok(await listLive(live))
      }
      return await cold(
        record,
        async (request, cwd) => {
          await save(request)
          if (!cwd) {
            return savedToggle('chat')
          }
          return ok(await listCold(request, cwd))
        },
        codexHome
      )
    } catch (error) {
      if (!saved) {
        throw error
      }
      return savedToggle(saved, error)
    }
  }

  const manage: NonNullable<StructuredAgentSessionAdapter['manageMcp']> = async (
    record,
    operation
  ) => {
    const live = liveSession(sessions, record.sessionId)
    if (operation.action === 'status') {
      // Avoid spawning a redundant cold app-server while the session's own start is in flight.
      if (!live && isStarting(record.sessionId)) {
        return { status: 'not-running' }
      }
      return ok(await list(record, live))
    }
    if (!SERVER_NAME.test(operation.server)) {
      throw new Error(`No MCP server named '${operation.server}'.`)
    }
    switch (operation.action) {
      case 'signIn': {
        // Codex's callback listener lives in the app-server, which only a running chat keeps up.
        if (!live) {
          clearSignIn(record.sessionId)
          return { status: 'not-running' }
        }
        const login = await requestLogin(liveRequest(live), operation.server, live.threadId)
        const servers = await listLive(live)
        // The URL comes from the MCP server's OAuth metadata; clients open only web pages.
        const url = agentSessionMcpWebUrl(login.authorizationUrl)
        clearSignIn(record.sessionId)
        if (!url) {
          return ok(servers)
        }
        const ttlMs = SIGN_IN_WINDOW_SECONDS * 1000
        const entry: PendingSignIn = {
          server: operation.server,
          redirectUri: readRedirectUri(login.authorizationUrl),
          expiresAt: Date.now() + ttlMs,
          timer: setTimeout(() => {
            if (signIns.get(record.sessionId) === entry) {
              signIns.delete(record.sessionId)
            }
          }, ttlMs)
        }
        entry.timer.unref?.()
        signIns.set(record.sessionId, entry)
        return {
          status: 'ok',
          servers,
          signIn: { server: operation.server, url, finish: 'callback' }
        }
      }
      case 'finishSignIn': {
        const now = Date.now()
        pruneExpiredSignIns(now)
        if (!live) {
          clearSignIn(record.sessionId)
        }
        const pending = signIns.get(record.sessionId)
        const callback =
          pending && pending.server === operation.server && pending.expiresAt > now
            ? matchingCodexMcpCallback(operation.callbackUrl, pending.redirectUri)
            : null
        if (!callback) {
          throw new Error(MISMATCH)
        }
        await deliverCodexMcpCallback(callback)
        clearSignIn(record.sessionId)
        return ok(await list(record, live))
      }
      case 'reconnect': {
        if (!live) {
          return { status: 'not-running' }
        }
        await liveRequest(live)('config/mcpServer/reload', undefined, {
          timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS
        })
        return ok(await listLive(live))
      }
      case 'toggle':
        if (!CODEX_MCP_TOML_KEY.test(operation.server)) {
          throw new Error(`Orca can't turn ${operation.server} on or off.`)
        }
        return toggle(record, live, operation.server, operation.enabled)
    }
  }
  return Object.assign(manage, { forget: clearSignIn })
}

const ok = (servers: AgentSessionMcpServer[]): AgentSessionMcpResult => ({ status: 'ok', servers })

function liveSession(sessions: Map<string, CodexSession>, sessionId: string): CodexSession | null {
  const session = sessions.get(sessionId)
  return session && !session.ended && !session.connection.closed ? session : null
}

const liveRequest =
  (live: CodexSession): CodexMcpRequest =>
  (method, params, options) =>
    live.connection.request(method, params, options)

const listLive = (live: CodexSession): Promise<AgentSessionMcpServer[]> =>
  listCodexMcpServers(liveRequest(live), {
    threadId: live.threadId,
    cwd: live.permissions?.cwd ?? null
  })

const listCold = (request: CodexMcpRequest, cwd: string | null) =>
  listCodexMcpServers(request, { threadId: null, cwd })

async function requestLogin(
  request: CodexMcpRequest,
  name: string,
  threadId: string | null
): Promise<CodexLogin> {
  const reply = await request(
    'mcpServer/oauth/login',
    { name, timeoutSecs: SIGN_IN_WINDOW_SECONDS, ...(threadId ? { threadId } : {}) },
    { timeoutMs: CODEX_MCP_RPC_TIMEOUT_MS }
  )
  const authorizationUrl = readStringField(reply, 'authorizationUrl')
  if (!authorizationUrl) {
    throw new Error(`Codex did not start a sign-in for ${name}.`)
  }
  return { authorizationUrl }
}

function readStringField(value: unknown, key: string): string | null {
  const field = isRecord(value) ? value[key] : null
  return typeof field === 'string' ? field : null
}
