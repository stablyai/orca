import { homedir } from 'node:os'
import { resolve } from 'node:path'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { MCP_SKILL_NOTICES } from '../../../shared/native-chat/input/composer/native-chat-reported-skill'
import {
  readUserClaudeConfigDir,
  resolveClaudeDefaultHome
} from '../../claude-accounts/profiles/claude-profile-paths'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { McpSkillsServer } from '../../mcp-skills/mcp-skills-client'
import {
  mcpSkillsListings,
  type McpSkillsListing,
  type McpSkillsListOptions
} from '../../mcp-skills/mcp-skills-listing'
import type { ClaudeCliFlag } from '../cli-capabilities/claude-cli-flag-support'
import { claudeVersionReaches } from '../cli-capabilities/claude-hook-event-versions'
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
  strictMcpConfig?: boolean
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
    strictMcpConfig: boolean
    readOnly: boolean
  }) => Promise<ClaudeAtRestMcpServerTarget[]>
  readPlanType?: (
    accountHomePath: string,
    env?: Readonly<Record<string, string>>
  ) => Promise<string | undefined>
  list?: (server: McpSkillsServer, options?: McpSkillsListOptions) => Promise<McpSkillsListing>
  budgetMs?: number
  hostListFolder?: () => string
}

export type ClaudeAtRestMcpSkillsResult = {
  rows: AgentSessionSlashCommand[]
  pendingUntil?: Promise<boolean>
}

const comparePathKey = (value: string): string =>
  normalizeRuntimePathForComparison(isWindowsAbsolutePathLike(value) ? value : resolve(value))

/** Derive managed vs system plan lookup from the unpinned system default, never the probe's pinned env. */
export function resolveAtRestClaudePlanReadOptions(
  accountHomePath: string,
  options?: { systemConfigDir?: string; homeDir?: string }
): { managed: boolean; systemConfigDir?: string } {
  const defaultHome = resolveClaudeDefaultHome(
    options?.homeDir ?? homedir(),
    options?.systemConfigDir
  )
  const managed = comparePathKey(accountHomePath) !== comparePathKey(defaultHome)
  return {
    managed,
    ...(!managed && options?.systemConfigDir ? { systemConfigDir: options.systemConfigDir } : {})
  }
}

async function readDefaultAtRestPlanType(accountHomePath: string): Promise<string | undefined> {
  const systemConfigDir =
    getClaudeProfileRouter()?.userConfigDir() ?? readUserClaudeConfigDir(process.env)
  return readClaudePlanTypeForConfigDir(
    accountHomePath,
    resolveAtRestClaudePlanReadOptions(accountHomePath, { systemConfigDir })
  )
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
}): Promise<ClaudeAtRestMcpSkillsResult> {
  const { record, cwd, accountHomePath, policyInputs, signal, deps } = input
  const versionOk =
    policyInputs.cliSupportsClientComposed === true ||
    claudeVersionReaches(policyInputs.version, CLIENT_COMPOSED_MIN_VER)
  if (!versionOk) {
    return { rows: [] }
  }
  const planType = await waitForPromiseWithSignal(
    (deps?.readPlanType ?? ((dir) => readDefaultAtRestPlanType(dir)))(
      accountHomePath,
      policyInputs.env
    ),
    signal
  )
  // Fail-closed: mirror live ClaudeMcpSkills policy, refusing strictPluginOnly (no user/project/host servers).
  const policy = mcpSkillsPolicy(policyInputs.settings, policyInputs.account, planType)
  if (!policy?.allowed || policy.strictPluginOnly) {
    return { rows: [] }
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
      strictMcpConfig: policyInputs.strictMcpConfig === true,
      readOnly
    }),
    signal
  )
  if (targets.length === 0) {
    return { rows: [] }
  }
  const list = deps?.list ?? mcpSkillsListings.list.bind(mcpSkillsListings)
  const budgetMs = deps?.budgetMs ?? AT_REST_MCP_SKILLS_BUDGET_MS
  let timedOut = false
  let lateHasSkills = false
  let remaining = 0
  const resolved: { target: ClaudeAtRestMcpServerTarget; listing: McpSkillsListing | null }[] =
    targets.map((target) => ({ target, listing: null }))
  const pending = targets.map(async (target, index) => {
    if (target.kind !== 'http') {
      return
    }
    remaining += 1
    try {
      const listing = await list(target.server, { priority: 'background', signal }).catch(
        (): McpSkillsListing => ({ status: 'none' })
      )
      if (!timedOut) {
        resolved[index] = { target, listing }
      } else if (
        (listing.status === 'listed' && listing.skills.length > 0) ||
        listing.status === 'unauthorized'
      ) {
        lateHasSkills = true
      }
    } finally {
      remaining -= 1
    }
  })
  const allSettled = Promise.all(pending)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await waitForPromiseWithSignal(
      Promise.race([
        allSettled,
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
  const pendingUntil = timedOut && remaining > 0 ? allSettled.then(() => lateHasSkills) : undefined
  return {
    rows: rowsFromResolvedTargets(resolved),
    ...(pendingUntil ? { pendingUntil } : {})
  }
}
