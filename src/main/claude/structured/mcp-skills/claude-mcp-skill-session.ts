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
import { errorMessage } from '../../../../shared/errors/error-message'
import * as E from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import * as L from '../../../mcp-skills/mcp-skills-listing'
import { readClaudeOAuthCredentials } from '../../../rate-limits/providers/claude/claude-oauth-credentials'
import { claudeVersionReaches } from '../../cli-capabilities/claude-hook-event-versions'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import { manageClaudeMcp } from '../lifecycle/claude-structured-mcp'
import { claudeMcpToolIndex } from '../mcp-apps/claude-mcp-tool-index'
import type { ClaudeSession } from '../claude-structured-session-state'
import * as S from './claude-mcp-skills'

const SETTINGS_TIMEOUT_MS = 15_000
const INVOKE_REFRESH_BUDGET_MS = 3_000
const INVOKE_CONNECTING_POLL_MS = 150
// Older CLIs ignore `client_composed` and expand `@path` references inside untrusted SKILL.md.
export const CLIENT_COMPOSED_MIN_VER = '2.1.248'

export function resolveClaudeStdioServer(
  session: ClaudeSession,
  row: McpServerStatus
): McpSkillsServer | null {
  const cfg = E.record(row.config)
  const { cwd, mcpServers } = session.initialization ?? {}
  const entry = (row.source ?? row.scope) === 'dynamic' ? E.record(mcpServers?.[row.name]) : null
  if (
    !cwd ||
    !entry ||
    (cfg?.type ?? 'stdio') !== 'stdio' ||
    (entry.type ?? 'stdio') !== 'stdio' ||
    typeof cfg?.command !== 'string' ||
    entry.command !== cfg.command
  ) {
    return null
  }
  const args = Array.isArray(cfg.args)
    ? cfg.args.filter((a): a is string => typeof a === 'string')
    : []
  const env = E.stringRecord(entry.env)
  return { name: row.name, transport: 'stdio', command: cfg.command, args, env, cwd }
}

export async function readClaudeOAuthMetadataForConfigDir(
  dir: string,
  options?: { managed?: boolean; systemConfigDir?: string }
): Promise<S.ClaudeOAuthMetadata> {
  const managed = options?.managed === true
  const sysDir = options?.systemConfigDir
  const creds = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: dir,
    keychainConfigDir: managed ? dir : sysDir,
    unsuffixedKeychainFallback: !managed && !sysDir
  }).catch(() => null)
  return { planType: creds?.planType, mcpOAuthServers: creds?.mcpOAuthServers }
}

async function readSessionOAuthMetadata(session: ClaudeSession): Promise<S.ClaudeOAuthMetadata> {
  const { claudeConfigDir: dir, account, accountRecipe: recipe } = session.initialization ?? {}
  if (!dir) {
    return {}
  }
  return readClaudeOAuthMetadataForConfigDir(dir, {
    managed: account === 'managed',
    systemConfigDir: recipe?.route === 'system' ? (recipe.configDir ?? undefined) : undefined
  })
}

const verOf = (s: unknown): string | null =>
  typeof E.record(s)?.claude_code_version === 'string'
    ? String(E.record(s)?.claude_code_version)
    : null

async function readClaudeInitMeta(session: ClaudeSession) {
  const facts = await session.initialization?.facts?.catch(() => null)
  const init =
    facts?.initialization ?? (await session.connection?.initializationResult?.().catch(() => null))
  let proofMsg: unknown = null
  try {
    proofMsg = session.initialization?.proof?.seen()?.message
  } catch {}
  return {
    account: E.record(init)?.account ?? null,
    version: verOf(init) ?? verOf(facts?.init?.message) ?? verOf(proofMsg)
  }
}

export const claudeSessionCommands = (session: ClaudeSession | undefined) =>
  session?.mcpSkills?.withRows(session.commands.commands) ?? session?.commands.commands

export async function refreshClaudeMcpSkills(
  session: ClaudeSession | undefined,
  options?: {
    list?: (s: McpSkillsServer) => Promise<L.McpSkillsListing>
    probeStdioServer?: string
  }
): Promise<void> {
  const conn = session?.connection
  if (!session || !conn?.mcp || conn.closed) {
    return
  }
  const meta = await readClaudeInitMeta(session)
  if (!claudeVersionReaches(meta.version, CLIENT_COMPOSED_MIN_VER) || conn.closed) {
    return
  }
  const mcp = conn.mcp
  session.mcpSkills ??= new S.ClaudeMcpSkills()
  try {
    const changed = await session.mcpSkills.refresh({
      status: () => claudeMcpToolIndex(mcp).refresh(),
      settings: () => conn.getSettings({ timeoutMs: SETTINGS_TIMEOUT_MS }).catch(() => null),
      account: async () => meta.account,
      oauthMetadata: () => readSessionOAuthMetadata(session),
      list: options?.list ?? L.mcpSkillsListings.list.bind(L.mcpSkillsListings),
      resolveStdio: (row) => resolveClaudeStdioServer(session, row),
      ...(options?.probeStdioServer ? { probeStdioServer: options.probeStdioServer } : {})
    })
    if (changed && !conn.closed) {
      session.events?.publish({ activity: false })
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
      L.mcpSkillsListings.invalidateServer(operation.server)
      session?.mcpSkills?.clearCheckedServer(operation.server)
    }
    if (operation.action === 'toggle' && session?.mcpSkills?.dropServer(operation.server)) {
      session.events?.publish({ activity: false })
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

async function boundedRefresh(
  task: Promise<void>,
  signal: AbortSignal | undefined,
  budgetMs = INVOKE_REFRESH_BUDGET_MS
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const budget = new Promise<void>((r) => (timer = setTimeout(r, Math.max(0, budgetMs))))
    await waitForPromiseWithSignal(Promise.race([task, budget]), signal)
  } finally {
    clearTimeout(timer)
  }
}

async function sleepWithSignal(ms: number, signal: AbortSignal | undefined): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await waitForPromiseWithSignal(
      new Promise<void>((r) => {
        timer = setTimeout(r, Math.max(0, ms))
      }),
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
  read = L.readMcpSkillMarkdown,
  refresh = refreshClaudeMcpSkills,
  invalidate: (serverName: string) => void = (name) => L.mcpSkillsListings.invalidateServer(name)
): Promise<{ content: unknown[]; clientComposed: boolean }> {
  const pass = () => ({ content: [...content], clientComposed: false })
  const last = E.record(content.at(-1))
  const inv =
    last?.type === 'text' && typeof last.text === 'string'
      ? S.claudeMcpSkillInvocation(last.text)
      : null
  if (
    !inv ||
    !claudeVersionReaches(
      (await waitForPromiseWithSignal(readClaudeInitMeta(session), signal)).version,
      CLIENT_COMPOSED_MIN_VER
    )
  ) {
    return pass()
  }
  const offerOf = () => session.mcpSkills?.offerFor(inv.name, session.commands.commands)
  const formerOf = () => session.mcpSkills?.formerServerOf(inv.name, session.commands.commands)
  if (
    session.connection?.mcp &&
    !session.commands.commands?.some((c) => c.name === inv.name) &&
    !offerOf() &&
    !session.mcpSkills?.hasCheckedServer(inv.server)
  ) {
    const deadline = Date.now() + INVOKE_REFRESH_BUDGET_MS
    await boundedRefresh(refresh(session, { probeStdioServer: inv.server }), signal)
    // On a first prompt, an HTTP MCP server may still be connecting right after Claude spawns.
    while (
      !offerOf() &&
      !signal?.aborted &&
      session.mcpSkills?.isServerConnecting(inv.server) &&
      Date.now() < deadline
    ) {
      await sleepWithSignal(Math.min(INVOKE_CONNECTING_POLL_MS, deadline - Date.now()), signal)
      if (signal?.aborted || Date.now() >= deadline) {
        break
      }
      await boundedRefresh(
        refresh(session, { probeStdioServer: inv.server }),
        signal,
        deadline - Date.now()
      )
    }
  }
  let offer = offerOf()
  const former = offer ? undefined : formerOf()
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
      if (!(firstError instanceof E.McpSkillVerificationError) || signal?.aborted) {
        throw firstError
      }
      invalidate(offer.server.name)
      await boundedRefresh(refresh(session, { probeStdioServer: offer.server.name }), signal)
      offer = offerOf()
      if (!offer) {
        throw skillNoLongerOffered(inv.name, inv.server)
      }
      markdown = await read(offer.server, offer.entry, signal)
    }
  } catch (error) {
    if (signal?.aborted || error instanceof ClaudeDispatchContentError) {
      throw signal?.aborted ? signal.reason : error
    }
    const reason = errorMessage(error)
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
  const text = S.claudeMcpSkillPrompt(offer, markdown, inv.request)
  return { content: [...content.slice(0, -1), { type: 'text', text }], clientComposed: true }
}
