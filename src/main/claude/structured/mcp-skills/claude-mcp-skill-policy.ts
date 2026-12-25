import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import { record, type McpSkillEntry } from '../../../mcp-skills/mcp-skill-entries'
import type { McpSkillsServer } from '../../../mcp-skills/mcp-skills-client'
import type { ClaudeOAuthCredentialReadResult } from '../../../rate-limits/providers/claude/claude-oauth-credentials'

export type ClaudeOAuthMetadata = Pick<
  ClaudeOAuthCredentialReadResult,
  'planType' | 'mcpOAuthServers'
>

const SEG = '[A-Za-z0-9][A-Za-z0-9._-]{0,63}'
export const MCP_SKILL_SERVER_NAME = new RegExp(`^(?:plugin:${SEG}:)?${SEG}$`)
const RAW_PLAN = /^(?:(pro|max(?:_\d+x)?)|(team|enterprise))$/i
const DISPLAY_PLAN = /^claude (?:(pro|max(?: \d+x)?)|(team|enterprise))$/i
const escToken = (s: string) => s.replace(/%/g, '%25').replace(/:/g, '%3A')

const hasExplicitAuthHeader = (headers: Record<string, string>) =>
  Object.entries(headers).some(([k, v]) => k.toLowerCase() === 'authorization' && v.trim() !== '')

export function createClaudeManagedOAuthMatcher(entries: ClaudeOAuthMetadata['mcpOAuthServers']) {
  let byName: Map<string, Set<string>> | undefined
  return (server: Extract<McpSkillsServer, { transport: 'http' }>): boolean => {
    if (!entries?.length || hasExplicitAuthHeader(server.headers)) {
      return false
    }
    if (!byName) {
      byName = new Map<string, Set<string>>()
      for (const { name, url } of entries) {
        const urls = byName.get(name) ?? new Set<string>()
        byName.set(name, urls.add(url))
      }
    }
    return byName.get(server.name)?.has(server.url) === true
  }
}

export function mcpSkillsPolicy(settings: unknown, account: unknown, rawPlanType?: string) {
  const root = record(settings)
  const acct = record(account)
  if (!root || root.withheld === true || !Array.isArray(root.sources) || !acct) {
    return undefined
  }
  const display = typeof acct.subscriptionType === 'string' ? acct.subscriptionType.trim() : ''
  const blocked =
    !display ||
    display.toLowerCase() === 'claude api' ||
    (acct.apiProvider !== undefined && acct.apiProvider !== 'firstParty') ||
    (typeof acct.apiKeySource === 'string' && acct.apiKeySource !== 'none') ||
    acct.tokenSource === 'none'
  const raw = typeof rawPlanType === 'string' ? rawPlanType.trim() : ''
  const match = blocked ? null : raw ? RAW_PLAN.exec(raw) : DISPLAY_PLAN.exec(display)
  const managed = root.sources.map(record).filter((e) => e?.source === 'policySettings')
  const strictPluginOnly = managed.some((e) => {
    const v = record(e?.settings)?.strictPluginOnlyCustomization
    return v === true || (Array.isArray(v) && v.includes('skills'))
  })
  const flags = managed.map((e) => record(e?.settings)?.disableDirectMcpSkills)
  return match?.[1]
    ? { allowed: !flags.includes(true), strictPluginOnly }
    : match?.[2]
      ? { allowed: !flags.includes(true) && flags.includes(false), strictPluginOnly }
      : { allowed: false, strictPluginOnly: false }
}

export function disambiguatedSkillTokens(
  serverName: string,
  skills: readonly McpSkillEntry[]
): string[] {
  const counts = new Map<string, number>()
  skills.forEach((e) => counts.set(e.name, (counts.get(e.name) ?? 0) + 1))
  const segs = skills.map((e) =>
    e.uri
      .replace(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, '')
      .replace(/\/SKILL\.md$/, '')
      .split('/')
      .filter(Boolean)
  )
  return skills.map((entry, i) => {
    if ((counts.get(entry.name) ?? 0) <= 1) {
      return `${serverName}:${entry.name}`
    }
    const peers = skills.map((_, j) => j).filter((j) => skills[j].name === entry.name)
    for (let d = 2; d <= Math.max(...peers.map((j) => segs[j].length)); d += 1) {
      const candidate = segs[i].slice(-d).join('/')
      if (peers.every((j) => j === i || segs[j].slice(-d).join('/') !== candidate)) {
        return `${serverName}:${escToken(candidate)}`
      }
    }
    return `${serverName}:${escToken(entry.uri.replace(/\/SKILL\.md$/, ''))}`
  })
}

export function mergeClaudeMcpSkillRows(
  base: AgentSessionSlashCommand[] | undefined,
  rows: readonly AgentSessionSlashCommand[]
): AgentSessionSlashCommand[] | undefined {
  const claudes = new Set(base?.map((c) => c.name))
  const own = rows.filter((r) => !claudes.has(r.name))
  return own.length === 0 ? base : [...(base ?? []), ...own]
}
