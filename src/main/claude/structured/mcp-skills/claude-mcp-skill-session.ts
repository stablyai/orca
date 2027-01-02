import type { McpServerStatus } from '@anthropic-ai/claude-agent-sdk'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpResult
} from '../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { errorMessage } from '../../../../shared/errors/error-message'
import * as E from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import * as L from '../../../mcp-skills/mcp-skills-listing'
import { readClaudeOAuthCredentials } from '../../../rate-limits/providers/claude/claude-oauth-credentials'
import { claudeVersionReaches } from '../../cli-capabilities/claude-hook-event-versions'
import { ClaudeDispatchContentError } from '../dispatch/claude-structured-dispatch-content'
import { manageClaudeMcp } from '../lifecycle/claude-structured-mcp'
import {
  CLAUDE_MCP_APP_CALL_CAPABILITIES,
  claudeSupportsMcpApps
} from '../mcp-apps/claude-mcp-apps'
import { claudeMcpToolIndex } from '../mcp-apps/claude-mcp-tool-index'
import type { ClaudeSession } from '../claude-structured-session-state'
import { listClaudeToolSkills } from './claude-mcp-skill-tools'
import * as S from './claude-mcp-skills'
import { claudeMcpPromptName, connectClaudeMcpPromptServer } from './claude-mcp-prompt-server'
import { asPlainRecord } from '#shared/validation/plain-record'

const SETTINGS_TIMEOUT_MS = 15_000
const INVOKE_REFRESH_BUDGET_MS = 3_000
// Older CLIs ignore `client_composed` and expand `@path` references inside untrusted SKILL.md.
const CLIENT_COMPOSED_MIN_VER = '2.1.248'

export function resolveClaudeStdioServer(
  session: ClaudeSession,
  row: McpServerStatus
): McpSkillsServer | null {
  const cfg = asPlainRecord(row.config)
  const { cwd, mcpServers } = session.initialization ?? {}
  const entry =
    (row.source ?? row.scope) === 'dynamic' ? asPlainRecord(mcpServers?.[row.name]) : null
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

async function readSessionOAuthMetadata(session: ClaudeSession): Promise<S.ClaudeOAuthMetadata> {
  const { claudeConfigDir: dir, account, accountRecipe: recipe } = session.initialization ?? {}
  if (!dir) {
    return {}
  }
  const managed = account === 'managed'
  const sysDir = recipe?.route === 'system' ? (recipe.configDir ?? undefined) : undefined
  const creds = await readClaudeOAuthCredentials({
    credentialsFileConfigDir: dir,
    forRenewalCheck: true,
    keychainConfigDir: managed ? dir : sysDir,
    unsuffixedKeychainFallback: !managed && !sysDir
  }).catch(() => null)
  const known = creds && !creds.unavailable ? (creds.mcpOAuthServers ?? []) : undefined
  return { planType: creds?.planType, mcpOAuthServers: known }
}

const verOf = (s: unknown): string | null =>
  typeof asPlainRecord(s)?.claude_code_version === 'string'
    ? String(asPlainRecord(s)?.claude_code_version)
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
    account: asPlainRecord(init)?.account ?? null,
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
      launch: session.initialization,
      listThroughClaude: claudeSupportsMcpApps(
        session.capabilities ?? [],
        CLAUDE_MCP_APP_CALL_CAPABILITIES
      )
        ? (...args) => listClaudeToolSkills(mcp, ...args)
        : undefined,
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
  const session = sessions.get(sessionId)
  const finish =
    session && operation.action !== 'status'
      ? (session.mcpSkills ??= new S.ClaudeMcpSkills()).changes.begin(operation.server)
      : undefined
  const invalidate = () => {
    if (operation.action === 'status') {
      return
    }
    L.mcpSkillsListings.invalidateServer(operation.server)
    if (session?.mcpSkills?.dropServer(operation.server)) {
      session.events?.publish({ activity: false })
    }
  }
  try {
    invalidate()
    return await manageClaudeMcp(sessions, sessionId, operation)
  } finally {
    finish?.()
    invalidate()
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
    const budget = new Promise<void>((r) => (timer = setTimeout(r, INVOKE_REFRESH_BUDGET_MS)))
    await waitForPromiseWithSignal(Promise.race([task, budget]), signal)
  } finally {
    clearTimeout(timer)
  }
}

export async function withClaudeMcpSkill(
  session: ClaudeSession,
  content: readonly unknown[],
  signal?: AbortSignal,
  canUseMcpTools = false,
  read = L.readMcpSkillMarkdown,
  refresh = refreshClaudeMcpSkills,
  invalidate: (serverName: string) => void = (name) => L.mcpSkillsListings.invalidateServer(name)
): Promise<{
  content: unknown[]
  clientComposed: boolean
  validate?: () => void
  prepare?: () => Promise<unknown[]>
}> {
  const pass = () => ({ content: [...content], clientComposed: false })
  const last = asPlainRecord(content.at(-1))
  const text = last?.type === 'text' && typeof last.text === 'string' ? last.text : ''
  const mcpPrompt = claudeMcpPromptName(text)
  if (mcpPrompt) {
    await connectClaudeMcpPromptServer(session, mcpPrompt, signal)
    return pass()
  }
  const inv = S.claudeMcpSkillInvocation(text)
  if (
    !inv ||
    !claudeVersionReaches(
      (await waitForPromiseWithSignal(readClaudeInitMeta(session), signal)).version,
      CLIENT_COMPOSED_MIN_VER
    )
  ) {
    return pass()
  }
  const unavailable = () => skillNoLongerOffered(inv.name, inv.server)
  if (session.commands.commands?.some((c) => c.name === inv.name)) {
    return pass()
  }
  if (session.mcpSkills?.changes.has(inv.server)) {
    throw unavailable()
  }
  const offerOf = () => session.mcpSkills?.offerFor(inv.name, session.commands.commands)
  const formerOf = () => session.mcpSkills?.formerServerOf(inv.name, session.commands.commands)
  const requireToolAccess = () => {
    if (!canUseMcpTools) {
      const message = 'Only the host’s own clients can read signed-in MCP skills'
      throw new ClaudeDispatchContentError(
        message,
        agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(message, 'person')
        })
      )
    }
  }
  if (session.connection?.mcp && !offerOf() && !session.mcpSkills?.hasCheckedServer(inv.server)) {
    requireToolAccess()
    await boundedRefresh(refresh(session, { probeStdioServer: inv.server }), signal)
  }
  let offer = offerOf()
  const former = offer ? undefined : formerOf()
  if (former) {
    throw skillNoLongerOffered(inv.name, former)
  }
  if (!offer) {
    return pass()
  }
  const selected = offer
  const tools = selected.tools
  if (tools) {
    requireToolAccess()
    const generation = session.mcpSkills?.generation(inv.server)
    const validate = () => {
      const current = offerOf()
      if (
        session.mcpSkills?.generation(inv.server) !== generation ||
        current?.tools?.target !== tools.target ||
        current.entry.description !== selected.entry.description
      ) {
        throw unavailable()
      }
    }
    const prepare = async () => {
      validate()
      // This read holds the ordered writer, unlike a standalone app call.
      const readSignal = abortSignalWithTimeout(signal, 30_000)
      const read = tools.readThroughClaude(selected.entry, readSignal)
      const markdown = await waitForPromiseWithSignal(read, readSignal).catch(() => {
        throw signal?.aborted ? signal.reason : unavailable()
      })
      validate()
      const text = S.claudeMcpSkillPrompt(selected, markdown, inv.request)
      return [...content.slice(0, -1), { type: 'text', text }]
    }
    return { content: [], clientComposed: true, prepare, validate }
  }
  let markdown: string
  try {
    try {
      markdown = await read(offer.server, offer.entry, signal)
    } catch (firstError) {
      if (!(firstError instanceof E.McpSkillVerificationError) || signal?.aborted) {
        throw firstError
      }
      requireToolAccess()
      invalidate(offer.server.name)
      await boundedRefresh(refresh(session, { probeStdioServer: offer.server.name }), signal)
      offer = offerOf()
      if (!offer || offer.tools) {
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
  const prompt = S.claudeMcpSkillPrompt(offer, markdown, inv.request)
  return {
    content: [...content.slice(0, -1), { type: 'text', text: prompt }],
    clientComposed: true
  }
}
