// Types and concise text formatting for `orca bot context`.
import type {
  RuntimeRepoList,
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { parseExecutionHostId } from '../../shared/execution-host/execution-host'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { formatRepoList } from '../projects/repo-format'
import {
  formatListingHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { agentStateWords, worktreePsOpenAgent } from '../workspaces/worktree-ps-format'
import {
  formatWorkerListScope,
  type WorkerListRunScope
} from '../orchestration/workers/worker-list-run-scope'
import type { WORKER_LIST_VIEW } from '../orchestration/workers/worker-agent-views'
import { formatFieldPairs } from '../orchestration/agent-view'
import { formatBotItemList, type BotItemListView } from './bot-items-format'

export type BotContextRepoSummary = {
  id: string
  displayName: string
  path: string
  kind?: 'git' | 'folder'
  worktreeBaseRef?: string
  hidden?: true
}

export type BotContextWorktreeAgentSummary = {
  agentType: string | null
  state: string
  address?: string
  updatedAt: number
  taskTitle: string | null
}

export type BotContextWorktreeSummary = {
  worktreeId: string
  repoId: string
  repo: string
  displayName: string
  branch: string
  path: string
  workspaceKind?: 'git' | 'folder-workspace'
  hostId?: string
  status: string
  isActive: boolean
  isMainWorktree: boolean
  bot?: string
  parentWorktreeId: string | null
  liveTerminalCount: number
  unverifiableTerminalCount?: number
  terminalVerdict: 'live' | 'unverifiable' | 'none'
  linkedPR?: { number: number; state: string; url?: string }
  linkedIssue?: number
  linkedLinearIssue?: string
  lastActivityAt?: number
  agents: BotContextWorktreeAgentSummary[]
}

export type BotContextWorkerRow = ReturnType<typeof WORKER_LIST_VIEW.fields>['workers'][number]

export type BotContextResult = {
  bot: { id: string; name: string }
  repos: BotContextRepoSummary[]
  worktrees: {
    items: BotContextWorktreeSummary[]
    totalCount: number
    totalCountIsUpperBound?: true
    truncated: boolean
    hostScope?: WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope']
  }
  workers: {
    items: BotContextWorkerRow[]
    counts: Record<string, number>
    scope: WorkerListRunScope
    nextCursor?: string
  }
  items: {
    items: unknown[]
    counts: Record<string, unknown>
    nextCursor?: string
  }
  warnings?: string[]
}

export function summarizeWorktreeRow(
  row: RuntimeWorktreePsSummary & { terminalVerdict: 'live' | 'unverifiable' | 'none' }
): BotContextWorktreeSummary {
  return {
    worktreeId: row.worktreeId,
    repoId: row.repoId,
    repo: row.repo,
    displayName: row.displayName,
    branch: row.branch,
    path: row.path,
    ...(row.workspaceKind === 'folder-workspace' ? { workspaceKind: row.workspaceKind } : {}),
    ...(row.hostId ? { hostId: row.hostId } : {}),
    status: row.status,
    isActive: row.isActive,
    isMainWorktree: row.isMainWorktree,
    ...(row.bot ? { bot: row.bot } : {}),
    parentWorktreeId: row.parentWorktreeId,
    liveTerminalCount: row.liveTerminalCount,
    ...(row.unverifiableTerminalCount !== undefined
      ? { unverifiableTerminalCount: row.unverifiableTerminalCount }
      : {}),
    terminalVerdict: row.terminalVerdict,
    ...(row.linkedPR
      ? {
          linkedPR: {
            number: row.linkedPR.number,
            state: row.linkedPR.state,
            ...(row.linkedPR.url ? { url: row.linkedPR.url } : {})
          }
        }
      : {}),
    ...(row.linkedIssue !== null ? { linkedIssue: row.linkedIssue } : {}),
    ...(row.linkedLinearIssue ? { linkedLinearIssue: row.linkedLinearIssue } : {}),
    ...(row.lastActivityAt !== undefined ? { lastActivityAt: row.lastActivityAt } : {}),
    agents: row.agents.map((agent) => ({
      agentType: agent.agentType,
      state: agent.state,
      ...(agent.address ? { address: agent.address } : {}),
      updatedAt: agent.updatedAt,
      taskTitle: agent.taskTitle
    }))
  }
}

function formatWorktreeContextRow(row: RuntimeWorktreePsSummary): string {
  const openAgent = worktreePsOpenAgent(row)
  const agentPart = openAgent
    ? `agent ${openAgent.agentType ?? 'unknown'} ${agentStateWords(openAgent.state)}`
    : row.agents.length > 0
      ? `${row.agents.length} agent${row.agents.length === 1 ? '' : 's'}`
      : 'no agent open'
  const prPart = row.linkedPR
    ? `PR #${row.linkedPR.number} ${row.linkedPR.state.toLowerCase()}`
    : null
  const branchPart =
    row.workspaceKind !== 'folder-workspace' && row.branch ? `branch ${row.branch}` : null
  const ownerPart = row.bot ? `under bot ${row.bot}` : null
  const parsedHost = row.hostId ? parseExecutionHostId(row.hostId) : null
  const worktreeSelector =
    parsedHost?.kind === 'runtime'
      ? `--on ${quoteCliCommandArgument(parsedHost.environmentId)} --worktree id:${row.worktreeId}`
      : `--worktree id:${row.worktreeId}`
  return [
    `${row.displayName || row.branch}`,
    `${row.repo}${row.workspaceKind === 'folder-workspace' ? ' (folder)' : ''}`,
    `host=${row.hostId ?? 'unverifiable'}`,
    worktreeSelector,
    agentPart,
    ...(branchPart ? [branchPart] : []),
    ...(prPart ? [prPart] : []),
    ...(ownerPart ? [ownerPart] : [])
  ].join(' · ')
}

export function formatBotContextText(
  input: {
    botName: string
    repos: RuntimeRepoList
    repoTotalCount: number
    worktrees: RuntimeWorktreePsSummary[]
    worktreeTotalCount: number
    worktreeTotalIsUpperBound?: boolean
    worktreeTruncated: boolean
    worktreeHostScope?: WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope']
    workers: BotContextWorkerRow[]
    workersAvailable?: boolean
    workersHasCursor?: boolean
    workerCounts: Record<string, number>
    workerScope: WorkerListRunScope
    workerNextCursor?: string
    itemsView: BotItemListView
    warnings: string[]
  },
  now = Date.now()
): string {
  const sections: string[] = [`Bot: ${input.botName}`]

  const repoLines = [formatRepoList(input.repos)]
  if (input.repos.repos.length < input.repoTotalCount) {
    repoLines.push(`truncated: showing ${input.repos.repos.length} of ${input.repoTotalCount}`)
  }
  sections.push(`Repos (${input.repos.repos.length}):\n${repoLines.join('\n')}`)

  const worktreeLines =
    input.worktrees.length === 0
      ? ['No active worktrees.']
      : input.worktrees.map(formatWorktreeContextRow)
  if (input.worktreeTruncated) {
    worktreeLines.push(
      input.worktreeTotalIsUpperBound
        ? `truncated: showing ${input.worktrees.length} of at most ${input.worktreeTotalCount} (source list truncated before filtering)`
        : `truncated: showing ${input.worktrees.length} of ${input.worktreeTotalCount}`
    )
  }
  if (!input.worktreeHostScope || input.worktreeHostScope.omittedHostIds.length > 0) {
    worktreeLines.push(formatListingHostScope(input.worktreeHostScope))
  }
  sections.push(`Worktrees (${input.worktrees.length}):\n${worktreeLines.join('\n')}`)

  const emptyWorkersText =
    input.workersAvailable === false
      ? 'Workers unavailable (see Warnings).'
      : input.workerNextCursor || input.workersHasCursor
        ? 'No active workers on this page.'
        : 'No active workers.'
  const workerLines =
    input.workers.length === 0
      ? [emptyWorkersText]
      : input.workers.map((worker) => formatFieldPairs(worker))
  const countSummary = Object.entries(input.workerCounts)
    .filter(([, count]) => count > 0)
    .map(([state, count]) => `${state}=${count}`)
    .join(' ')
  if (countSummary) {
    workerLines.push(`Terminals: ${countSummary}`)
  }
  workerLines.push(formatWorkerListScope(input.workerScope))
  if (input.workerNextCursor) {
    workerLines.push(`More: --workers-cursor ${input.workerNextCursor}`)
  }
  sections.push(`Workers (${input.workers.length}):\n${workerLines.join('\n')}`)

  const itemsLines = [formatBotItemList({ ...input.itemsView, nextCursor: undefined }, now)]
  if (input.itemsView.nextCursor) {
    itemsLines.push(`More: --items-cursor ${input.itemsView.nextCursor}`)
  }
  sections.push(`Items (${input.itemsView.items.length}):\n${itemsLines.join('\n')}`)

  if (input.warnings.length > 0) {
    sections.push(`Warnings:\n${input.warnings.map((w) => `Warning: ${w}`).join('\n')}`)
  }

  return sections.join('\n\n')
}
