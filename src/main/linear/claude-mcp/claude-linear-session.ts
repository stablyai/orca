import { setTimeout as delay } from 'node:timers/promises'
import type { ClaudeStreamJsonConnection } from '../../claude/claude-stream-json-connection'
import { ensureOrcaUserDir, orcaUserDir } from '../../credentials/orca-user-directory'
import { CLAUDE_LINEAR_ERRORS, claudeLinearError } from '#shared/linear/claude-linear-errors'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import { acquire, release } from '../requests/linear-request-concurrency'
import { claudeLinearInvocation } from './claude-linear-invocation'
import {
  CLAUDE_LINEAR_VIEWER_ARGS,
  parseClaudeLinearViewer,
  unwrapMcpToolResult
} from './claude-linear-output'

const READ_TOOLS = ['GetCurrentUser', 'ListIssues', 'RetrieveEntities', 'SearchEntities'] as const
/** Not every Linear MCP server has these; a view that needs a missing one says so. */
const BROWSE_TOOLS = [
  'ListProjects',
  'ListIssueViews',
  'ListProjectViews',
  'ListTeams',
  'ListTeamMembers',
  'ListIssueLabels'
] as const
type ClaudeLinearTool = (typeof READ_TOOLS)[number] | (typeof BROWSE_TOOLS)[number]

const SERVER_WAIT_MS = 20_000
const SERVER_LISTING_GRACE_MS = 5_000
const CALL_TIMEOUT_MS = 20_000
const CALL_ATTEMPTS_MAX = 3
const SILENCE_MS = 3_000
// A changed Claude account is picked up once the idle process closes.
const IDLE_CLOSE_MS = 2 * 60_000

type ClaudeLinearSession = {
  connection: ClaudeStreamJsonConnection
  toolNames: ReadonlyMap<ClaudeLinearTool, string>
  viewer: { id: string; workspace: LinearWorkspace }
  retired?: true
}

export type ClaudeLinearCall = (
  tool: ClaudeLinearTool,
  args: Record<string, unknown>
) => Promise<unknown>

let session: Promise<ClaudeLinearSession> | null = null
let idleTimer: NodeJS.Timeout | undefined
let activeReads = 0

export function closeClaudeLinearSession(): void {
  const closing = session
  session = null
  clearTimeout(idleTimer)
  void closing?.then(
    ({ connection }) => connection.close(),
    () => undefined
  )
}

export function renewClaudeLinearSession(): void {
  const stale = session
  session = null
  void stale?.then(retire, () => undefined)
}

/** Runs reads on one warm Claude Code process. No prompt is ever sent, so no model turn is spent. */
export async function withClaudeLinear<T>(
  read: (call: ClaudeLinearCall, viewer: ClaudeLinearSession['viewer']) => Promise<T>,
  signal: AbortSignal
): Promise<T> {
  activeReads += 1
  clearTimeout(idleTimer)
  try {
    const { viewer } = await currentSession(signal)
    return await read((tool, args) => callToolOnLiveSession(viewer, tool, args, signal), viewer)
  } finally {
    activeReads -= 1
    if (activeReads === 0) {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(closeClaudeLinearSession, IDLE_CLOSE_MS)
      idleTimer.unref()
    }
  }
}

async function currentSession(signal: AbortSignal): Promise<ClaudeLinearSession> {
  throwIfSignalAborted(signal)
  const existing = session
  if (existing) {
    const open = await existing
    throwIfSignalAborted(signal)
    if (!open.connection.closed && !open.retired) {
      return open
    }
    if (session === existing) {
      session = null
    }
  }
  if (!session) {
    const opening = openSession()
    session = opening
    opening.catch(() => {
      if (session === opening) {
        session = null
      }
    })
  }
  return session
}

async function openSession(): Promise<ClaudeLinearSession> {
  let connection: ClaudeStreamJsonConnection
  const toolNames = new Map<ClaudeLinearTool, string>()
  // Loaded here so that reading Linear or GitHub without Claude never loads the agent modules.
  const [{ openClaudeStreamJsonConnection }, { claudeMcpToolName }] = await Promise.all([
    import('../../claude/claude-stream-json-connection'),
    import('../../claude/structured/mcp-apps/claude-mcp-tool-index')
  ])
  try {
    const { command, prefixArgs, env } = await claudeLinearInvocation()
    await ensureOrcaUserDir()
    connection = await openClaudeStreamJsonConnection(
      {
        pathToClaudeCodeExecutable: command,
        prefixArgs,
        env,
        // Not a project folder, so no repository's own MCP servers or settings load.
        cwd: orcaUserDir(),
        options: {
          settingSources: ['user'],
          settings: { disableAllHooks: true },
          permissionMode: 'default',
          extraArgs: { 'no-session-persistence': null }
        }
      },
      {
        // The user's deny rules and managed settings are applied before Claude asks here.
        canUseTool: async (tool, input) =>
          [...toolNames.values()].includes(tool)
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: 'Orca does not use this Linear tool.' }
      }
    )
  } catch (error) {
    console.warn('[linear] Claude Code did not start:', error)
    throw claudeLinearError(
      // The folder was just ensured, so an absent path is the command.
      error instanceof Error && 'code' in error && error.code === 'ENOENT'
        ? 'linear.claudeMissing'
        : 'linear.claudeFailed'
    )
  }
  try {
    const server = await findLinearServer(connection)
    for (const tool of [...READ_TOOLS, ...BROWSE_TOOLS]) {
      if (server.tools?.some(({ name }) => name === tool)) {
        toolNames.set(tool, claudeMcpToolName(server.name, tool))
      }
    }
    const me = await waitForPromiseWithSignal(
      sendTool({ connection, toolNames }, 'GetCurrentUser', CLAUDE_LINEAR_VIEWER_ARGS).then(
        unwrapMcpToolResult
      ),
      AbortSignal.timeout(CALL_TIMEOUT_MS)
    ).catch((error: unknown) => {
      throw readFailure('GetCurrentUser', error)
    })
    return { connection, toolNames, viewer: parseClaudeLinearViewer(me) }
  } catch (error) {
    const missing = connection.executableMissing
    void connection.close()
    throw missing ? claudeLinearError('linear.claudeMissing') : error
  }
}

/** Claude lists its servers before they connect, and claude.ai connectors a moment later still. */
async function findLinearServer(
  connection: ClaudeStreamJsonConnection
): Promise<Awaited<ReturnType<ClaudeStreamJsonConnection['mcpServerStatus']>>[number]> {
  const startedAt = Date.now()
  for (;;) {
    const servers = await connection.mcpServerStatus().catch((error: unknown) => {
      console.warn('[linear] Claude Code did not list its MCP servers:', error)
      throw claudeLinearError('linear.claudeFailed')
    })
    const linear = servers.filter(({ name }) => /linear/i.test(name))
    const usable = linear.find(
      ({ status, tools }) =>
        status === 'connected' &&
        READ_TOOLS.every((tool) => tools?.some(({ name }) => name === tool))
    )
    if (usable) {
      return usable
    }
    const waited = Date.now() - startedAt
    const pending = servers.some(({ status }) => status === 'pending')
    const settled = !pending && (linear.length > 0 || waited >= SERVER_LISTING_GRACE_MS)
    if (settled || waited >= SERVER_WAIT_MS) {
      throw claudeLinearError(
        linear.some(({ status }) => status === 'needs-auth')
          ? 'linear.claudeSignIn'
          : linear.some(({ status }) => status === 'failed' || status === 'pending')
            ? 'linear.claudeFailed'
            : 'linear.claudeNoServer'
      )
    }
    await delay(150)
  }
}

const isRefusal = (error: unknown): boolean =>
  error instanceof Error && /permission|denied/i.test(error.message)

function readFailure(tool: ClaudeLinearTool, error: unknown): Error {
  if (
    error instanceof Error &&
    Object.values<string>(CLAUDE_LINEAR_ERRORS).includes(error.message)
  ) {
    return error
  }
  console.warn(`[linear] ${tool} through Claude Code failed:`, error)
  return claudeLinearError(isRefusal(error) ? 'linear.claudeRefused' : 'linear.claudeFailed')
}

async function sendTool(
  { connection, toolNames }: Pick<ClaudeLinearSession, 'connection' | 'toolNames'>,
  tool: ClaudeLinearTool,
  args: Record<string, unknown>
): Promise<unknown> {
  const toolName = toolNames.get(tool)
  if (!connection.mcp || !toolName) {
    throw new Error('Claude Code cannot call this tool')
  }
  return connection.mcp.callTool(toolName, args)
}

function retire(stale: ClaudeLinearSession): void {
  if (!stale.retired) {
    stale.retired = true
    setTimeout(() => void stale.connection.close(), CALL_TIMEOUT_MS).unref()
  }
}

/** Reads are safe to repeat, so one that fails or stays silent is sent again and the first reply wins. */
export async function firstReply<T>(
  send: () => Promise<{ reply: Promise<T> }>,
  isFinal: (error: unknown) => boolean,
  silenceMs = SILENCE_MS
): Promise<T> {
  const replies: Promise<T>[] = []
  for (;;) {
    const last = replies.length === CALL_ATTEMPTS_MAX - 1
    let startFailure: unknown
    const sending = send()
    replies.push(sending.then(({ reply }) => reply))
    const first = Promise.any(replies).then((value) => ({ value }))
    // Raced from here, because an earlier reply can arrive while a fresh process still starts.
    const silence = sending.then(
      () => delay(last ? CALL_TIMEOUT_MS : silenceMs, null, { ref: false }),
      async (error: unknown) => {
        startFailure = error
        await delay(silenceMs, null, { ref: false })
        throw error
      }
    )
    try {
      const won = await Promise.race([first, silence])
      if (won) {
        return won.value
      }
      if (last) {
        throw new Error('Claude Code did not answer')
      }
    } catch (error) {
      const failure: unknown = error instanceof AggregateError ? error.errors.at(-1) : error
      if (last || failure === startFailure || isFinal(failure)) {
        throw failure
      }
    }
  }
}

/** Claude Code at times stops answering MCP calls until it is restarted, so a repeat uses a fresh process. */
async function callToolOnLiveSession(
  viewer: ClaudeLinearSession['viewer'],
  tool: ClaudeLinearTool,
  args: Record<string, unknown>,
  signal: AbortSignal
): Promise<unknown> {
  let used = await currentSession(signal)
  if (!used.toolNames.has(tool)) {
    throw claudeLinearError('linear.claudeUnsupported')
  }
  let sent = false
  await acquire(signal)
  try {
    const answer = firstReply(async () => {
      throwIfSignalAborted(signal)
      if (sent) {
        retire(used)
      }
      used = await currentSession(signal)
      if (used.viewer.workspace.id !== viewer.workspace.id) {
        throw claudeLinearError('linear.claudeOtherWorkspace')
      }
      // The read may already hold rows, or a user id, from the account it started with.
      if (used.viewer.id !== viewer.id) {
        throw claudeLinearError('linear.claudeFailed')
      }
      sent = true
      return { reply: sendTool(used, tool, args).then(unwrapMcpToolResult) }
    }, isRefusal).catch((error: unknown) => {
      if (signal.aborted) {
        throw error
      }
      if (!isRefusal(error)) {
        retire(used)
      }
      throw readFailure(tool, error)
    })
    return await waitForPromiseWithSignal(answer, signal)
  } finally {
    release()
  }
}
