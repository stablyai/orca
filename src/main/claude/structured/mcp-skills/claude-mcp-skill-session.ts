import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  McpSkillVerificationError,
  record,
  stringRecord
} from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import {
  mcpSkillsListings,
  readMcpSkillMarkdown,
  type McpSkillsListing
} from '../../../mcp-skills/mcp-skills-listing'
import { readClaudeOAuthCredentials } from '../../../rate-limits/providers/claude/claude-oauth-credentials'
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

export function resolveClaudeStdioServer(
  session: ClaudeSession,
  row: McpServerStatus
): McpSkillsServer | null {
  const status = record(row.config)
  const { cwd, mcpServers } = session.initialization ?? {}
  const entry = (row.source ?? row.scope) === 'dynamic' ? record(mcpServers?.[row.name]) : null
  if (
    !cwd ||
    !entry ||
    (status?.type ?? 'stdio') !== 'stdio' ||
    (entry.type ?? 'stdio') !== 'stdio' ||
    typeof status?.command !== 'string' ||
    entry.command !== status.command
  ) {
    return null
  }
  return {
    name: row.name,
    transport: 'stdio',
    command: status.command,
    args: Array.isArray(status.args)
      ? status.args.filter((a): a is string => typeof a === 'string')
      : [],
    env: stringRecord(entry.env),
    cwd
  }
}

async function readSessionPlanType(session: ClaudeSession): Promise<string | undefined> {
  const dir = session.initialization?.claudeConfigDir
  if (!dir) {
    return undefined
  }
  const managed = session.initialization.account === 'managed'
  const recipe = session.initialization.accountRecipe
  const sysDir = recipe?.route === 'system' ? (recipe.configDir ?? undefined) : undefined
  const creds = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: dir,
    keychainConfigDir: managed ? dir : sysDir,
    unsuffixedKeychainFallback: !managed && !sysDir
  }).catch(() => null)
  return creds?.planType
}

const versionOf = (s: unknown): string | null =>
  typeof record(s)?.claude_code_version === 'string' ? String(record(s)?.claude_code_version) : null

async function readClaudeInitMeta(session: ClaudeSession) {
  const facts = await session.initialization?.facts?.catch(() => null)
  const init =
    facts?.initialization ?? (await session.connection?.initializationResult?.().catch(() => null))
  let proofMsg: unknown = null
  try {
    proofMsg = session.initialization?.proof?.seen()?.message
  } catch {}
  return {
    account: record(init)?.account ?? null,
    version: versionOf(init) ?? versionOf(facts?.init?.message) ?? versionOf(proofMsg)
  }
}

export const claudeSessionCommands = (session: ClaudeSession | undefined) =>
  session?.mcpSkills
    ? session.mcpSkills.withRows(session.commands.commands)
    : session?.commands.commands

export async function refreshClaudeMcpSkills(
  session: ClaudeSession | undefined,
  options?: {
    list?: (server: McpSkillsServer) => Promise<McpSkillsListing>
    probeStdioServer?: string
  }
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
      planType: () => readSessionPlanType(session),
      list: options?.list ?? mcpSkillsListings.list.bind(mcpSkillsListings),
      resolveStdio: (row) => resolveClaudeStdioServer(session, row),
      ...(options?.probeStdioServer ? { probeStdioServer: options.probeStdioServer } : {})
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
      session?.mcpSkills?.clearCheckedServer(operation.server)
    }
    if (operation.action === 'toggle' && session?.mcpSkills?.dropServer(operation.server)) {
      session.events?.publish()
    }
    void refreshClaudeMcpSkills(session)
  }
}

const skillUnavailable = (message: string, detail: string) =>
  new ClaudeDispatchContentError(
    message,
    agentSessionFailureFact('commandUnavailable', { detail: providerDiagnostic(detail, 'person') })
  )

const skillNoLongerOffered = (name: string, server: string) =>
  skillUnavailable(
    `MCP skill ${name} is no longer offered`,
    `${server} doesn’t offer /${name} right now. Type / to see its skills.`
  )

async function boundedRefresh(task: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const budget = new Promise<void>(
      (r) => (timer = setTimeout(r, DIRECT_INVOKE_REFRESH_BUDGET_MS))
    )
    await waitForPromiseWithSignal(Promise.race([task, budget]), signal)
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
  const pass = () => ({ content: [...content], clientComposed: false })
  const last = record(content.at(-1))
  const inv =
    last?.type === 'text' && typeof last.text === 'string'
      ? claudeMcpSkillInvocation(last.text)
      : null
  if (!inv) {
    return pass()
  }
  const { version } = await waitForPromiseWithSignal(readClaudeInitMeta(session), signal)
  if (!claudeVersionReaches(version, CLIENT_COMPOSED_FIRST_VERSION)) {
    return pass()
  }
  const offerOf = () => session.mcpSkills?.offerFor(inv.name, session.commands.commands)
  const formerOf = () => session.mcpSkills?.formerServerOf(inv.name, session.commands.commands)
  if (
    session.connection?.mcp &&
    !session.commands.commands?.some((c) => c.name === inv.name) &&
    !offerOf() &&
    !formerOf() &&
    !session.mcpSkills?.hasCheckedServer(inv.server)
  ) {
    await boundedRefresh(refresh(session, { probeStdioServer: inv.server }), signal)
  }
  let offer: McpSkillOffer | undefined = offerOf()
  const former = !offer ? formerOf() : undefined
  if (former) {
    throw skillNoLongerOffered(inv.name, former)
  }
  if (!offer) {
    return pass()
  }
  let markdown: string
  try {
    try {
      markdown = await read(offer.server, offer.entry, signal)
    } catch (firstError) {
      if (!(firstError instanceof McpSkillVerificationError) || signal?.aborted) {
        throw firstError
      }
      invalidate(offer.server.name)
      await boundedRefresh(refresh(session, { probeStdioServer: offer.server.name }), signal)
      const refreshed = offerOf()
      if (!refreshed) {
        throw skillNoLongerOffered(inv.name, offer.server.name)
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
    throw skillUnavailable(
      `MCP skill ${inv.name} could not be loaded`,
      `The skill /${inv.name} couldn’t be loaded from ${offer.server.name}: ${reason}`
    )
  }
  if (!offerOf()) {
    if (formerOf() === undefined) {
      return pass()
    }
    throw skillNoLongerOffered(inv.name, offer.server.name)
  }
  return {
    content: [
      ...content.slice(0, -1),
      { type: 'text', text: claudeMcpSkillPrompt(offer, markdown, inv.request) }
    ],
    clientComposed: true
  }
}
