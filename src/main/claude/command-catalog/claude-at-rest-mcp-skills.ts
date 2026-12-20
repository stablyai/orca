import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { MCP_SKILL_NOTICES } from '../../../shared/native-chat/input/composer/native-chat-reported-skill'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { McpSkillsServer } from '../../mcp-skills/mcp-skills-client'
import { mcpSkillsListings, type McpSkillsListing } from '../../mcp-skills/mcp-skills-listing'
import type { ClaudeCliFlag } from '../cli-capabilities/claude-cli-flag-support'
import { claudeVersionReaches } from '../cli-capabilities/claude-hook-event-versions'
import { claudeConfigDirEnvPatch } from '../structured/launch/claude-config-dir-pin'
import {
  CLIENT_COMPOSED_MIN_VER,
  readClaudePlanTypeForConfigDir
} from '../structured/mcp-skills/claude-mcp-skill-session'
import {
  disambiguatedSkillTokens,
  mcpSkillsPolicy
} from '../structured/mcp-skills/claude-mcp-skills'
import {
  claudeAtRestMcpStamp,
  resolveClaudeAtRestHttpMcpServers,
  type ClaudeAtRestMcpServerTarget
} from './claude-at-rest-mcp-servers'

export { claudeAtRestMcpStamp, resolveClaudeAtRestHttpMcpServers }
export type { ClaudeAtRestMcpServerTarget }

/** Keeps an unreachable HTTP MCP server from hiding Claude's own `/` commands for 45s. */
const AT_REST_MCP_SKILLS_BUDGET_MS = 4_000

export const CLAUDE_CLIENT_COMPOSED_MCP_SKILLS_FLAG: ClaudeCliFlag = {
  option: 'client_composed_mcp_skills',
  firstVersion: CLIENT_COMPOSED_MIN_VER
}

export type ClaudeAtRestMcpPolicyInputs = {
  version: string | null
  cliSupportsClientComposed?: boolean
  mcpConfigRefused?: boolean
  account: unknown
  settings: unknown
  env?: Readonly<Record<string, string>>
}

export type ClaudeAtRestMcpSkillsDeps = {
  readOnlySession?: (sessionId: string) => boolean
  resolveServers?: (input: {
    record: AgentSessionRecord
    cwd: string
    accountHomePath: string
    env: NodeJS.ProcessEnv
    mcpConfigRefused: boolean
    readOnly: boolean
  }) => Promise<ClaudeAtRestMcpServerTarget[]>
  readPlanType?: (
    accountHomePath: string,
    env?: Readonly<Record<string, string>>
  ) => Promise<string | undefined>
  list?: (server: McpSkillsServer) => Promise<McpSkillsListing>
  budgetMs?: number
  hostListFolder?: () => string
}

async function readDefaultAtRestPlanType(
  accountHomePath: string,
  env: Readonly<Record<string, string>> | undefined
): Promise<string | undefined> {
  const baseEnv = env ?? process.env
  const pinned = claudeConfigDirEnvPatch(accountHomePath, { env: baseEnv }).CLAUDE_CONFIG_DIR
  const systemConfigDir =
    getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(baseEnv)
  return readClaudePlanTypeForConfigDir(accountHomePath, {
    managed: pinned !== undefined,
    ...(pinned === undefined && systemConfigDir ? { systemConfigDir } : {})
  })
}

function rowsFromResolvedTargets(
  resolved: readonly { target: ClaudeAtRestMcpServerTarget; listing: McpSkillsListing | null }[]
): AgentSessionSlashCommand[] {
  const rows: AgentSessionSlashCommand[] = []
  const seen = new Set<string>()
  for (const { target, listing } of resolved) {
    const notice =
      target.kind === 'needs-auth'
        ? MCP_SKILL_NOTICES.needsSignIn
        : listing?.status === 'unauthorized'
          ? MCP_SKILL_NOTICES.signInNotShared
          : null
    if (notice) {
      const name = target.kind === 'needs-auth' ? `${target.name}:` : `${target.server.name}:`
      rows.push({ name, kind: 'skill', description: notice, unavailableReason: notice, mcp: true })
      continue
    }
    if (target.kind !== 'http' || listing?.status !== 'listed') {
      continue
    }
    const tokens = disambiguatedSkillTokens(target.server.name, listing.skills)
    listing.skills.forEach((entry, index) => {
      const name = tokens[index]
      if (name && !seen.has(name)) {
        seen.add(name)
        rows.push({ name, kind: 'skill', description: entry.description, mcp: true })
      }
    })
  }
  return rows
}

export async function discoverClaudeAtRestMcpSkills(input: {
  record: AgentSessionRecord
  cwd: string
  accountHomePath: string
  policyInputs: ClaudeAtRestMcpPolicyInputs
  signal: AbortSignal
  deps?: ClaudeAtRestMcpSkillsDeps
  onLateSkills?: () => void
}): Promise<AgentSessionSlashCommand[]> {
  const { record, cwd, accountHomePath, policyInputs, signal, deps, onLateSkills } = input
  const versionOk =
    policyInputs.cliSupportsClientComposed === true ||
    claudeVersionReaches(policyInputs.version, CLIENT_COMPOSED_MIN_VER)
  if (!versionOk) {
    return []
  }
  const planType = await waitForPromiseWithSignal(
    (deps?.readPlanType ?? readDefaultAtRestPlanType)(accountHomePath, policyInputs.env),
    signal
  )
  // Fail-closed: mirror live ClaudeMcpSkills policy, refusing strictPluginOnly (no user/project/host servers).
  const policy = mcpSkillsPolicy(policyInputs.settings, policyInputs.account, planType)
  if (!policy?.allowed || policy.strictPluginOnly) {
    return []
  }
  const readOnly = deps?.readOnlySession?.(record.sessionId) === true
  const env: NodeJS.ProcessEnv = policyInputs.env ?? process.env
  const targets = await waitForPromiseWithSignal(
    (
      deps?.resolveServers ??
      ((args) =>
        resolveClaudeAtRestHttpMcpServers({ ...args, hostListFolder: deps?.hostListFolder }))
    )({
      record,
      cwd,
      accountHomePath,
      env,
      mcpConfigRefused: policyInputs.mcpConfigRefused === true,
      readOnly
    }),
    signal
  )
  if (targets.length === 0) {
    return []
  }
  const list = deps?.list ?? mcpSkillsListings.list.bind(mcpSkillsListings)
  const budgetMs = deps?.budgetMs ?? AT_REST_MCP_SKILLS_BUDGET_MS
  let timedOut = false
  let notifiedLate = false
  const resolved: { target: ClaudeAtRestMcpServerTarget; listing: McpSkillsListing | null }[] =
    targets.map((target) => ({ target, listing: null }))
  const pending = targets.map(async (target, index) => {
    if (target.kind !== 'http') {
      return
    }
    const listing = await list(target.server).catch((): McpSkillsListing => ({ status: 'none' }))
    if (!timedOut) {
      resolved[index] = { target, listing }
      return
    }
    if (
      !notifiedLate &&
      ((listing.status === 'listed' && listing.skills.length > 0) ||
        listing.status === 'unauthorized')
    ) {
      notifiedLate = true
      onLateSkills?.()
    }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await waitForPromiseWithSignal(
      Promise.race([
        Promise.all(pending),
        new Promise<void>((resolveTimer) => {
          timer = setTimeout(() => {
            timedOut = true
            resolveTimer()
          }, budgetMs)
        })
      ]),
      signal
    )
  } finally {
    clearTimeout(timer)
  }
  return rowsFromResolvedTargets(resolved)
}
