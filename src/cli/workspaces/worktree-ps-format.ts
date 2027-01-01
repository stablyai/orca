// `orca worktree ps` as text: per workspace, what an agent reading it needs to tell what the work is
// and where it stands: its name, project, owner bot, PR and issue, and each agent's last exchange.
import {
  composeWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '#shared/worktree/host-qualified-identity'
import type {
  RuntimeWorktreeAgentRow,
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type { BotRosterEntry } from '../../shared/bot-roster'
import { sliceAtGraphemeCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { formatWorktreePsTerminalFields } from './worktree-ps-terminal-verdict'
import { formatWorktreePsProgramStatus } from './worktree-ps-program-status'
import { formatAddressLines, formatParentLine, type WorkspaceAnnotation } from './workspace-address'
import { workspaceAnnotationOf } from './workspace-format'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { UNCACHED_LINKED_PR_STATE } from '../../shared/worktree/catalog/runtime-worktree-contracts'

type PsRow = RuntimeWorktreePsSummary & Partial<WorkspaceAnnotation>

const EXCHANGE_CHARS = 240
/** Children shown by name on a parent's row; the rest are counted. */
const CHILDREN_NAMED = 3
const LOCAL_BRANCH_PREFIX = 'refs/heads/'

/** Strip only the local branch namespace; tags, remote refs and absent branches stay as sent. */
export function shortWorktreePsBranch(branch: string): string {
  return branch.startsWith(LOCAL_BRANCH_PREFIX) ? branch.slice(LOCAL_BRANCH_PREFIX.length) : branch
}

function visibleBranch(row: Pick<RuntimeWorktreePsSummary, 'branch'>): string {
  return row.branch ? shortWorktreePsBranch(row.branch) : ''
}

const AGENT_STATE_WORDS: Record<string, string> = {
  working: 'working',
  blocked: 'blocked on an approval',
  waiting: 'waiting for an answer',
  // A finished turn: the agent is open, at its prompt.
  done: 'idle'
}

/** One line, cut to what a listing shows of an exchange. */
export function oneLine(text: string | null | undefined): string | null {
  const flat = text?.replace(/\s+/g, ' ').trim()
  if (!flat) {
    return null
  }
  return flat.length > EXCHANGE_CHARS
    ? `${sliceAtGraphemeCodeUnitLimit(flat, EXCHANGE_CHARS - 1)}…`
    : flat
}

export function ago(at: number | undefined, now: number): string | null {
  if (!at) {
    return null
  }
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 60) {
    return `${minutes}m ago`
  }
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`
}

export function agentStateWords(state: string): string {
  return AGENT_STATE_WORDS[state] ?? state
}

export function agentOutcomeSuffix(
  agent: AgentMainAgentVerdictSource,
  subject = agent.state === 'done' ? '' : 'lead '
): string {
  const mark = agentVerdictDisplayMark(agent)
  return mark ? ` (${subject}${mark})` : ''
}

/** The sidebar's freshness rule: an old report of a turn in progress doesn't say it still is. */
export function reportedStateWords(agent: RuntimeWorktreeAgentRow, now: number): string {
  const words = agentStateWords(agent.state) + agentOutcomeSuffix(agent)
  const fresh = agent.subagentObservation
    ? agent.subagentObservation === 'live'
    : isAgentStatusFresh(agent, now)
  return agent.state === 'done' || fresh
    ? words
    : `last reported ${words}, current state unverified`
}

/** Hosts up to v1.4.72 send rows without `agents`, which does not mean that none is open. */
export function reportsAgents(row: RuntimeWorktreePsSummary): boolean {
  return Array.isArray(row.agents)
}

export function isBusyStatus(status: RuntimeWorktreePsSummary['status']): boolean {
  return status === 'working' || status === 'permission'
}

function worktreePsAgents(
  row: RuntimeWorktreePsSummary | undefined
): readonly RuntimeWorktreeAgentRow[] {
  return row?.agents ?? []
}

/** The agent a hand-off or message goes to: the open one most recently active. */
export function worktreePsOpenAgent(row: RuntimeWorktreePsSummary | undefined) {
  return [...worktreePsAgents(row)]
    .filter((agent) => agent.address)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
}

/** Hosts through v1.4.134 report only terminal output. Newer hosts track workspace activity separately. */
export function worktreePsLastActive(row: RuntimeWorktreePsSummary): number {
  return Math.max(
    row.lastActivityAt ?? 0,
    row.lastOutputAt ?? 0,
    ...worktreePsAgents(row).map((agent) => agent.updatedAt ?? 0)
  )
}

function noAgentLine(row: RuntimeWorktreePsSummary): string {
  if (!reportsAgents(row)) {
    return `agents not reported by this host (status: ${row.status})`
  }
  // A terminal's title alone can say this: the agent runs, but its row is missing.
  return isBusyStatus(row.status) ? `agent not listed (status: ${row.status})` : 'no agent open'
}

// The branch and PR name the work it was made for; a finished PR says so, as its agents may have moved on.
function linkLine(row: RuntimeWorktreePsSummary): string | null {
  const parts: string[] = []
  const pr = row.linkedPR
  if (pr) {
    const title = pr.title ? ` "${oneLine(pr.title)}"` : ''
    const checks = pr.checksStatus ? `, checks ${pr.checksStatus}` : ''
    parts.push(`PR #${pr.number} ${pr.state.toLowerCase()}${title}${checks}`)
  }
  if (row.linkedLinearIssue) {
    parts.push(`Linear ${row.linkedLinearIssue}`)
  }
  if (row.linkedIssue !== null) {
    parts.push(`issue #${row.linkedIssue}`)
  }
  const branch = visibleBranch(row)
  if (row.workspaceKind !== 'folder-workspace' && branch) {
    parts.unshift(`branch ${branch}`)
  }
  if (parts.length === 0) {
    return null
  }
  // Why: `unknown` means the host has no cached PR state yet; it is in progress, not earlier work.
  const finished =
    pr && !['open', 'draft', UNCACHED_LINKED_PR_STATE].includes(pr.state.toLowerCase())
  return `${finished ? 'earlier work: ' : ''}${parts.join(' · ')}`
}

function agentLines(agent: RuntimeWorktreePsSummary['agents'][number], now: number): string[] {
  // A live terminal Orca has no handle for (a row restored after a restart) can't be messaged yet.
  const state =
    !agent.address && agent.hasLivePty
      ? `open, no handle yet${agentOutcomeSuffix(agent, 'last turn ')}`
      : reportedStateWords(agent, now)
  const when = ago(agent.updatedAt, now)
  const address = agent.address ? ` (--terminal ${agent.address})` : ''
  const asked = oneLine(agent.prompt)
  const said = oneLine(agent.lastAssistantMessage)
  const meta = agentMetaLine(agent)
  return [
    `agent ${agent.agentType ?? 'unknown'} ${state}${when ? `, ${when}` : ''}${address}`,
    ...(asked ? [`  last asked: ${asked}`] : []),
    ...(said ? [`  last said: ${said}`] : []),
    ...(meta ? [meta] : [])
  ]
}

function agentMetaLine(agent: RuntimeWorktreeAgentRow): string | null {
  if (!agent.kind && !agent.dispatchId) {
    return null
  }
  const parts: string[] = []
  if (agent.kind) {
    parts.push(`kind: ${agent.kind}`)
  }
  const task = agent.taskTitle?.replace(/\s+/g, ' ').trim()
  if (task) {
    parts.push(`task: ${task}`)
  }
  if (agent.dispatchId) {
    parts.push(`dispatch: ${agent.dispatchId}`)
  }
  return parts.length ? `  ${parts.join('  ')}` : null
}

type LineageNames = {
  parents: ReadonlyMap<HostScopedWorktreeKey, string>
  children: ReadonlyMap<HostScopedWorktreeKey, string>
}

// Which workspace started which: a coordinator's own exchanges rarely say what its children work on.
function lineageLines(row: RuntimeWorktreePsSummary, names: LineageNames): string[] {
  const key = (id: string) => composeWorktreeHostIdentity(row.hostId, id)
  // The sidebar's precedence: worktree, then folder workspace, then another machine.
  const parent =
    (row.parentWorktreeId ? names.parents.get(key(row.parentWorktreeId)) : undefined) ??
    row.workspaceLineage?.parentWorkspaceKey ??
    (row.crossStoreParent
      ? `${row.crossStoreParent.parent.workspaceKey} on another machine`
      : undefined)
  const children = row.childWorktreeIds ?? []
  const named = children.flatMap((id) => names.children.get(key(id)) ?? []).slice(0, CHILDREN_NAMED)
  const more = children.length - named.length
  const list = named.length ? `: ${named.join(', ')}${more ? ` and ${more} more` : ''}` : ''
  return [
    ...(parent ? [`under ${parent}`] : []),
    ...(children.length
      ? [`started ${children.length} ${children.length === 1 ? 'workspace' : 'workspaces'}${list}`]
      : [])
  ]
}

function formatRow(row: PsRow, now: number, names: LineageNames): string {
  const owner = row.botHome ? `home of bot ${row.bot}` : row.bot ? `under bot ${row.bot}` : null
  const active = ago(worktreePsLastActive(row), now)
  const header = [
    `${row.displayName || visibleBranch(row)}`,
    `${row.repo}${row.workspaceKind === 'folder-workspace' ? ' (folder)' : ''}`,
    `host=${row.hostId ?? 'unverifiable'}`,
    ...(active ? [`active ${active}`] : []),
    ...(owner ? [owner] : [])
  ].join(' · ')
  const links = linkLine(row)
  const agents = worktreePsAgents(row)
  const annotation = workspaceAnnotationOf(row)
  return [
    header,
    `--worktree ${quoteCliCommandArgument(`id:${row.worktreeId}`)}${row.workspaceKind === 'folder-workspace' ? `  ${row.path}` : ''}${annotation ? `${formatParentLine(annotation)}${formatAddressLines(annotation)}` : ''}`,
    ...lineageLines(row, names),
    // What its agents are doing now leads; a branch's PR can be long merged while they moved on.
    ...(agents.length ? agents.flatMap((agent) => agentLines(agent, now)) : [noAgentLine(row)]),
    ...(links ? [links] : []),
    `${formatWorktreePsTerminalFields(row)}  unread:${row.unread ? 'yes' : 'no'}${formatWorktreePsProgramStatus(agents)}`,
    // An agent's own words say more than its terminal's last line (often a spinner or an error).
    ...(row.preview && !agents.some((agent) => agent.lastAssistantMessage)
      ? [`preview: ${row.preview}`]
      : [])
  ].join('\n')
}

function formatOtherBots(bots: readonly BotRosterEntry[]): string {
  return [
    'Other bots, and what each is for:',
    ...bots.map((bot) => `- ${bot.name}: ${bot.specialty ?? 'not set up yet'}`)
  ].join('\n')
}

export function formatWorktreePs(
  result: WithAnnotatedHostScope<
    Omit<RuntimeWorktreePsResult, 'worktrees'> & { worktrees: PsRow[] }
  >,
  now = Date.now(),
  otherBots: readonly BotRosterEntry[] = [],
  beforeSince?: readonly RuntimeWorktreePsSummary[]
): string {
  const scope = formatListingHostScope(result.hostScope)
  if (result.worktrees.length === 0) {
    return otherBots.length
      ? `No worktrees found.\n\n${formatOtherBots(otherBots)}\n\n${scope}`
      : `No worktrees found.\n${scope}`
  }
  const children = new Map(
    result.worktrees.map((row) => [
      composeWorktreeHostIdentity(row.hostId, row.worktreeId),
      row.displayName || visibleBranch(row)
    ])
  )
  // Only parent hints may use older rows already returned to this caller.
  const parents = beforeSince ? new Map(children) : children
  for (const row of beforeSince ?? []) {
    if (row.hostId && !row.isArchived) {
      const key = composeWorktreeHostIdentity(row.hostId, row.worktreeId)
      parents.set(key, row.displayName || visibleBranch(row))
    }
  }
  const names = { parents, children }
  const body = [
    ...result.worktrees.map((row) => formatRow(row, now, names)),
    ...(otherBots.length ? [formatOtherBots(otherBots)] : [])
  ].join('\n\n')
  const bodyWithScope = `${body}\n\n${scope}`
  return result.truncated
    ? `${bodyWithScope}\ntruncated: showing ${result.worktrees.length} of ${result.totalCount}`
    : bodyWithScope
}
