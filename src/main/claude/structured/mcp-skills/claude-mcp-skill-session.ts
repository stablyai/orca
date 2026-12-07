import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { manageClaudeMcp } from '../lifecycle/claude-structured-mcp'
import { record } from '../../../mcp-skills/mcp-skill-entries'
import { mcpSkillsListings, readMcpSkillMarkdown } from '../../../mcp-skills/mcp-skills-listing'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  ClaudeMcpSkills,
  claudeMcpSkillInvocation,
  claudeMcpSkillPrompt
} from './claude-mcp-skills'

const SETTINGS_READ_TIMEOUT_MS = 15_000

/** Claude's own commands with the chat's MCP skills after them. */
export function claudeSessionCommands(session: ClaudeSession | undefined) {
  return session?.mcpSkills
    ? session.mcpSkills.withRows(session.commands.commands)
    : session?.commands.commands
}

/** Looks again at this chat's MCP servers and their skills, and publishes a changed list. */
export async function refreshClaudeMcpSkills(
  session: ClaudeSession | undefined,
  list = mcpSkillsListings.list.bind(mcpSkillsListings)
): Promise<void> {
  const connection = session?.connection
  const mcp = connection?.mcp
  if (!session || !connection || !mcp || connection.closed) {
    return
  }
  session.mcpSkills ??= new ClaudeMcpSkills()
  try {
    const changed = await session.mcpSkills.refresh({
      status: mcp.status,
      settings: () =>
        connection.getSettings({ timeoutMs: SETTINGS_READ_TIMEOUT_MS }).catch(() => null),
      list,
      cwd: session.initialization.cwd
    })
    if (changed && !connection.closed) {
      session.events?.publish()
    }
  } catch (error) {
    // The list keeps what it showed; the next menu asks again.
    console.warn('[mcp-skills] could not read the chat’s MCP servers', error)
  }
}

/** Runs an `/mcp` operation; a server turned off stops offering its skills before it returns. */
export async function manageClaudeMcpWithSkills(
  sessions: ReadonlyMap<string, ClaudeSession>,
  sessionId: string,
  operation: AgentSessionMcpOperation
): Promise<AgentSessionMcpResult> {
  try {
    return await manageClaudeMcp(sessions, sessionId, operation)
  } finally {
    const session = sessions.get(sessionId)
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

/**
 * The message content with a leading `/<server>:<skill>` replaced by that skill's verified SKILL.md
 * and the user's request; unchanged when the prompt names no MCP skill this chat offers.
 */
export async function withClaudeMcpSkill(
  session: ClaudeSession,
  content: readonly unknown[],
  signal?: AbortSignal,
  read = readMcpSkillMarkdown
): Promise<unknown[]> {
  const last = record(content.at(-1))
  const invocation =
    session.mcpSkills && last?.type === 'text' && typeof last.text === 'string'
      ? claudeMcpSkillInvocation(last.text)
      : null
  const offer =
    invocation && session.mcpSkills?.offerFor(invocation.name, session.commands.commands)
  const formerServer =
    invocation && !offer
      ? session.mcpSkills?.formerServerOf(invocation.name, session.commands.commands)
      : undefined
  if (invocation && formerServer) {
    throw skillNoLongerOffered(invocation.name, formerServer)
  }
  if (!invocation || !offer) {
    return [...content]
  }
  let markdown: string
  try {
    markdown = await read(offer.server, offer.entry, signal)
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason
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
  // A refresh during the read may have withdrawn the skill; offers are compared by name.
  if (!session.mcpSkills?.offerFor(invocation.name, session.commands.commands)) {
    // Claude listing the name itself wins: the token goes to Claude untouched.
    if (
      session.mcpSkills?.formerServerOf(invocation.name, session.commands.commands) === undefined
    ) {
      return [...content]
    }
    throw skillNoLongerOffered(invocation.name, offer.server.name)
  }
  return [
    ...content.slice(0, -1),
    { type: 'text', text: claudeMcpSkillPrompt(offer, markdown, invocation.request) }
  ]
}
