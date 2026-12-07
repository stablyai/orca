import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { McpSkillVerificationError, record } from '../../../mcp-skills/mcp-skill-entries'
import { mcpSkillsListings, readMcpSkillMarkdown } from '../../../mcp-skills/mcp-skills-listing'
import { claudeVersionReaches } from '../../cli-capabilities/claude-hook-event-versions'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import { manageClaudeMcp } from '../lifecycle/claude-structured-mcp'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  ClaudeMcpSkills,
  claudeMcpSkillInvocation,
  claudeMcpSkillPrompt,
  type McpSkillOffer
} from './claude-mcp-skills'

const SETTINGS_READ_TIMEOUT_MS = 15_000
const DIRECT_INVOKE_REFRESH_BUDGET_MS = 3_000
// Older CLIs ignore `client_composed` and expand `@path` references inside untrusted SKILL.md.
const CLIENT_COMPOSED_FIRST_VERSION = '2.1.248'

const versionOf = (source: unknown): string | null =>
  typeof record(source)?.claude_code_version === 'string'
    ? String(record(source)?.claude_code_version)
    : null

async function readClaudeInitMeta(
  session: ClaudeSession
): Promise<{ account: unknown; version: string | null }> {
  const facts = session.initialization?.facts
    ? await session.initialization.facts.catch(() => null)
    : null
  const init =
    facts?.initialization ?? (await session.connection?.initializationResult?.().catch(() => null))
  let proofMsg: unknown
  try {
    proofMsg = session.initialization?.proof?.seen()?.message
  } catch {
    proofMsg = null
  }
  return {
    account: record(init)?.account ?? null,
    version: versionOf(init) ?? versionOf(facts?.init?.message) ?? versionOf(proofMsg)
  }
}

export function claudeSessionCommands(session: ClaudeSession | undefined) {
  return session?.mcpSkills
    ? session.mcpSkills.withRows(session.commands.commands)
    : session?.commands.commands
}

export async function refreshClaudeMcpSkills(
  session: ClaudeSession | undefined,
  list = mcpSkillsListings.list.bind(mcpSkillsListings)
): Promise<void> {
  const connection = session?.connection
  const mcp = connection?.mcp
  if (!session || !connection || !mcp || connection.closed) {
    return
  }
  const meta = await readClaudeInitMeta(session)
  if (!claudeVersionReaches(meta.version, CLIENT_COMPOSED_FIRST_VERSION) || connection.closed) {
    return
  }
  session.mcpSkills ??= new ClaudeMcpSkills()
  try {
    const changed = await session.mcpSkills.refresh({
      status: mcp.status,
      settings: () =>
        connection.getSettings({ timeoutMs: SETTINGS_READ_TIMEOUT_MS }).catch(() => null),
      account: async () => meta.account,
      list,
      cwd: session.initialization.cwd
    })
    if (changed && !connection.closed) {
      session.events?.publish()
    }
  } catch (error) {
    console.warn('[mcp-skills] could not read the chat’s MCP servers', error)
  }
}

export async function manageClaudeMcpWithSkills(
  sessions: ReadonlyMap<string, ClaudeSession>,
  sessionId: string,
  operation: AgentSessionMcpOperation
): Promise<AgentSessionMcpResult> {
  try {
    return await manageClaudeMcp(sessions, sessionId, operation)
  } finally {
    const session = sessions.get(sessionId)
    if (operation.action === 'toggle' || operation.action === 'reconnect') {
      mcpSkillsListings.invalidateServer(operation.server)
    }
    if (operation.action === 'toggle' && session?.mcpSkills?.dropServer(operation.server)) {
      session.events?.publish()
    }
    void refreshClaudeMcpSkills(session)
  }
}

function skillNoLongerOffered(name: string, server: string): ClaudeDispatchContentError {
  return new ClaudeDispatchContentError(
    `MCP skill ${name} is no longer offered`,
    agentSessionFailureFact('commandUnavailable', {
      detail: providerDiagnostic(
        `${server} doesn’t offer /${name} right now. Type / to see its skills.`,
        'person'
      )
    })
  )
}

async function boundedRefresh(task: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await waitForPromiseWithSignal(
      Promise.race([
        task,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DIRECT_INVOKE_REFRESH_BUDGET_MS)
        })
      ]),
      signal
    )
  } finally {
    clearTimeout(timer)
  }
}

export async function withClaudeMcpSkill(
  session: ClaudeSession,
  content: readonly unknown[],
  signal?: AbortSignal,
  read = readMcpSkillMarkdown,
  refresh = refreshClaudeMcpSkills,
  invalidate: (serverName: string) => void = (name) => mcpSkillsListings.invalidateServer(name)
): Promise<{ content: unknown[]; clientComposed: boolean }> {
  const last = record(content.at(-1))
  const invocation =
    last?.type === 'text' && typeof last.text === 'string'
      ? claudeMcpSkillInvocation(last.text)
      : null
  if (!invocation) {
    return { content: [...content], clientComposed: false }
  }
  const { version } = await waitForPromiseWithSignal(readClaudeInitMeta(session), signal)
  if (!claudeVersionReaches(version, CLIENT_COMPOSED_FIRST_VERSION)) {
    return { content: [...content], clientComposed: false }
  }
  // Support direct `/<server>:<skill>` sends even if the user never opened the `/` menu first.
  if (
    !session.mcpSkills &&
    session.connection?.mcp &&
    !session.commands.commands?.some((command) => command.name === invocation.name)
  ) {
    await boundedRefresh(refresh(session), signal)
  }
  let offer: McpSkillOffer | undefined = session.mcpSkills?.offerFor(
    invocation.name,
    session.commands.commands
  )
  const formerServer = !offer
    ? session.mcpSkills?.formerServerOf(invocation.name, session.commands.commands)
    : undefined
  if (formerServer) {
    throw skillNoLongerOffered(invocation.name, formerServer)
  }
  if (!offer) {
    return { content: [...content], clientComposed: false }
  }
  let markdown: string
  try {
    try {
      markdown = await read(offer.server, offer.entry, signal)
    } catch (firstError) {
      if (!(firstError instanceof McpSkillVerificationError) || signal?.aborted) {
        throw firstError
      }
      // Refresh the listing once on digest/frontmatter mismatch so server-side edits recover.
      invalidate(offer.server.name)
      await boundedRefresh(refresh(session), signal)
      const refreshed = session.mcpSkills?.offerFor(invocation.name, session.commands.commands)
      if (!refreshed) {
        throw skillNoLongerOffered(invocation.name, offer.server.name)
      }
      offer = refreshed
      markdown = await read(offer.server, offer.entry, signal)
    }
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason
    }
    if (error instanceof ClaudeDispatchContentError) {
      throw error
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new ClaudeDispatchContentError(
      `MCP skill ${invocation.name} could not be loaded`,
      agentSessionFailureFact('commandUnavailable', {
        detail: providerDiagnostic(
          `The skill /${invocation.name} couldn’t be loaded from ${offer.server.name}: ${reason}`,
          'person'
        )
      })
    )
  }
  if (!session.mcpSkills?.offerFor(invocation.name, session.commands.commands)) {
    if (
      session.mcpSkills?.formerServerOf(invocation.name, session.commands.commands) === undefined
    ) {
      return { content: [...content], clientComposed: false }
    }
    throw skillNoLongerOffered(invocation.name, offer.server.name)
  }
  return {
    content: [
      ...content.slice(0, -1),
      { type: 'text', text: claudeMcpSkillPrompt(offer, markdown, invocation.request) }
    ],
    clientComposed: true
  }
}
