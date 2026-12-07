// `orca bot context`: single-call orientation combining registered repos, active worktrees,
// supervised workers, and open bot items over parallel RPCs.
import type {
  RuntimeRepoList,
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import { callerChat } from '../automations/automation-caller-chat'
import {
  annotateOmittedHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'
import { WORKTREE_PS_SINCE_READ_LIMIT } from '../workspaces/worktree-ps-recent'
import { projectWorktreePsTerminalVerdict } from '../workspaces/worktree-ps-terminal-verdict'
import {
  resolveWorkerListRunScope,
  type WorkerListRunScope
} from '../orchestration/workers/worker-list-run-scope'
import { WORKER_LIST_VIEW } from '../orchestration/workers/worker-agent-views'
import type { WorkerListResult } from '../orchestration/workers/worker-view-results'
import { callBots, findBot } from './bot'
import { botItemJsonView } from './bot-item-cli-status'
import type { BotItemListView } from './bot-items-format'
import {
  formatBotContextText,
  summarizeWorktreeRow,
  type BotContextResult,
  type BotContextWorkerRow
} from './bot-context-format'

const BOT_CONTEXT_MAX_LIMIT = 100

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function recomputeCappedHostScope(
  original: WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope'],
  visible: readonly RuntimeWorktreePsSummary[],
  eligible: readonly RuntimeWorktreePsSummary[]
): WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope'] {
  if (!original || visible.length >= eligible.length) {
    return original
  }
  const covered = new Set<ExecutionHostId>()
  for (const row of visible) {
    if (row.hostId) {
      covered.add(row.hostId)
    }
  }
  const omitted = new Set<ExecutionHostId>(original.omittedHostIds)
  for (const row of eligible) {
    if (row.hostId && !covered.has(row.hostId)) {
      omitted.add(row.hostId)
    }
  }
  if (covered.size > 0) {
    for (const hostId of original.hostIds) {
      if (!covered.has(hostId)) {
        omitted.add(hostId)
      }
    }
  }
  return {
    hostIds: covered.size > 0 ? [...covered].sort() : [...original.hostIds],
    omittedHostIds: [...omitted].sort()
  }
}

export const BOT_CONTEXT_HANDLERS: Record<string, CommandHandler> = {
  'bot context': async ({ flags, client, cwd, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined && limit > BOT_CONTEXT_MAX_LIMIT) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--limit must be between 1 and ${BOT_CONTEXT_MAX_LIMIT}`
      )
    }
    const itemsCursor = getPresentStringFlag(flags, 'items-cursor')
    const workersCursor = getPresentStringFlag(flags, 'workers-cursor')
    const here = flags.has('here')
    const all = flags.has('all')
    const includeRemote = flags.has('include-remote')
    const botId = selector ? (await findBot(client, selector)).id : undefined

    const readAcrossServers = includeRemote && !client.isRemote
    // Read past bot-home and archived rows before applying the section limit.
    const psParams = limit !== undefined ? { limit: WORKTREE_PS_SINCE_READ_LIMIT } : {}

    const [reposResponse, psResponse, itemsResponse, workersOutcome] = await Promise.all([
      client.call<RuntimeRepoList>('repo.list'),
      readAcrossServers
        ? readWorktreePsAcrossServers(client, psParams)
        : client.call<WithAnnotatedHostScope<RuntimeWorktreePsResult>>('worktree.ps', psParams),
      callBots<BotItemListView>(client, 'bots.items.list', {
        ...callerChat(),
        ...(botId ? { botId } : {}),
        ...(all ? { all: true } : {}),
        ...(here ? { here: true } : {}),
        ...(itemsCursor ? { cursor: itemsCursor } : {}),
        ...(limit !== undefined ? { limit } : {})
      }),
      (async () => {
        const scope = await resolveWorkerListRunScope(flags, cwd, client)
        try {
          const response = await client.call<WorkerListResult>('orchestration.workerList', {
            paginate: true,
            run: scope.run,
            ...(includeRemote ? { includeRemote: true } : {}),
            ...(workersCursor ? { cursor: workersCursor } : {}),
            ...(limit !== undefined ? { limit } : {})
          })
          return { ok: true as const, scope, result: response.result }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            ok: false as const,
            scope,
            warning: `Could not read workers: ${message}`
          }
        }
      })()
    ])

    const eligibleWorktrees = psResponse.result.worktrees.filter(
      (row) => !row.botHome && !row.isArchived
    )
    const excludedWorktreeCount = psResponse.result.worktrees.length - eligibleWorktrees.length
    const visibleWorktrees =
      limit !== undefined ? eligibleWorktrees.slice(0, limit) : eligibleWorktrees
    const worktrees = visibleWorktrees.map(projectWorktreePsTerminalVerdict)
    const worktreeHostScope = recomputeCappedHostScope(
      psResponse.result.hostScope,
      visibleWorktrees,
      eligibleWorktrees
    )
    const scopedHostHolder = { hostScope: worktreeHostScope }
    await annotateOmittedHostScope(scopedHostHolder)
    const worktreeTotalCount = psResponse.result.truncated
      ? Math.max(eligibleWorktrees.length, psResponse.result.totalCount - excludedWorktreeCount)
      : eligibleWorktrees.length
    const worktreeTruncated =
      psResponse.result.truncated || visibleWorktrees.length < eligibleWorktrees.length

    const allRepos = reposResponse.result.repos
    const visibleRepos = limit !== undefined ? allRepos.slice(0, limit) : allRepos

    const warnings: string[] = []
    let workerRows: BotContextWorkerRow[] = []
    let workerCounts: Record<string, number> = {}
    let workerScope: WorkerListRunScope = workersOutcome.scope
    let workerNextCursor: string | undefined

    if (workersOutcome.ok) {
      const projected = WORKER_LIST_VIEW.fields({
        ...workersOutcome.result,
        scope: workersOutcome.scope
      })
      workerRows = all
        ? projected.workers
        : projected.workers.filter((worker) => worker.terminalState !== 'released')
      workerCounts = workersOutcome.result.counts
      workerScope = projected.scope
      workerNextCursor = projected.nextCursor
      if (projected.warnings?.length) {
        warnings.push(...projected.warnings)
      }
    } else {
      warnings.push(workersOutcome.warning)
    }

    const itemsView = itemsResponse.result
    const jsonItems = botItemJsonView(itemsView)

    const result: BotContextResult = {
      bot: { id: itemsView.botId, name: itemsView.botName },
      repos: visibleRepos.map((repo) => ({
        id: repo.id,
        displayName: repo.displayName,
        path: repo.path,
        ...(repo.kind ? { kind: repo.kind } : {}),
        ...(repo.worktreeBaseRef ? { worktreeBaseRef: repo.worktreeBaseRef } : {}),
        ...(typeof repo.hiddenAt === 'number' ? { hidden: true as const } : {})
      })),
      worktrees: {
        items: worktrees.map(summarizeWorktreeRow),
        totalCount: worktreeTotalCount,
        truncated: worktreeTruncated,
        ...(scopedHostHolder.hostScope ? { hostScope: scopedHostHolder.hostScope } : {})
      },
      workers: {
        items: workerRows,
        counts: workerCounts,
        scope: workerScope,
        ...(workerNextCursor ? { nextCursor: workerNextCursor } : {})
      },
      items: {
        items: Array.isArray(jsonItems.items) ? jsonItems.items : [],
        counts: isRecord(jsonItems.counts) ? jsonItems.counts : {},
        ...(itemsView.nextCursor ? { nextCursor: itemsView.nextCursor } : {})
      },
      ...(warnings.length > 0 ? { warnings } : {})
    }

    printResult({ ...reposResponse, result }, json, () =>
      formatBotContextText(
        {
          botName: itemsView.botName,
          repos: { ...reposResponse.result, repos: visibleRepos },
          repoTotalCount: allRepos.length,
          worktrees,
          worktreeTotalCount,
          worktreeTruncated,
          worktreeHostScope: scopedHostHolder.hostScope,
          workers: workerRows,
          workerCounts,
          workerScope,
          workerNextCursor,
          itemsView,
          warnings
        },
        Date.now()
      )
    )
  }
}
