// `orca bot context`: single-call orientation combining registered repos, active worktrees,
// supervised workers, and open bot items over parallel RPCs.
import type {
  RuntimeRepoList,
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getPresentStringFlag } from '../arguments/flags'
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
const WORKER_LIST_CURSOR_HINT = 'Follow page.nextCursor with --cursor.'
const PAIRED_SERVER_WORKERS_WARNING = /^Showing the newest \d+ of \d+ workers on paired servers\.$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rewriteWorkerListWarnings(
  rpcWarnings: readonly string[],
  nextCursor: string | undefined
): string[] {
  const cursorHint = nextCursor
    ? `Follow workers.nextCursor with --workers-cursor ${nextCursor}.`
    : 'Follow workers.nextCursor with --workers-cursor.'
  return rpcWarnings.map((warning) => {
    if (warning.includes(WORKER_LIST_CURSOR_HINT)) {
      return warning.replace(WORKER_LIST_CURSOR_HINT, cursorHint)
    }
    if (PAIRED_SERVER_WORKERS_WARNING.test(warning)) {
      return `${warning} Pass --environment <server> (or \`orca orchestration worker-list --on <server>\`) to inspect more rows on a paired server.`
    }
    return warning
  })
}

function recomputeWorktreeHostScope(
  original: WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope'],
  visible: readonly RuntimeWorktreePsSummary[],
  eligible: readonly RuntimeWorktreePsSummary[],
  rawCount: number
): WithAnnotatedHostScope<RuntimeWorktreePsResult>['hostScope'] {
  if (!original) {
    return undefined
  }
  const capped = visible.length < eligible.length
  const filtered = eligible.length < rawCount
  if (!capped && !filtered) {
    return original
  }
  const covered = new Set<ExecutionHostId>()
  for (const row of visible) {
    if (row.hostId) {
      covered.add(row.hostId)
    }
  }
  const omitted = new Set<ExecutionHostId>(original.omittedHostIds)
  if (capped) {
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
  }
  const hostIds =
    visible.length === 0 ? [] : covered.size > 0 ? [...covered].sort() : [...original.hostIds]
  return {
    hostIds,
    omittedHostIds: [...omitted].sort()
  }
}

export const BOT_CONTEXT_HANDLERS: Record<string, CommandHandler> = {
  'bot context': async ({ flags, client, cwd, json }) => {
    const selector = getPresentStringFlag(flags, 'bot')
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
        const requiresWorkerPage = includeRemote || Boolean(workersCursor) || limit !== undefined
        try {
          const response = await client.call<WorkerListResult>('orchestration.workerList', {
            paginate: true,
            run: scope.run,
            ...(includeRemote ? { includeRemote: true } : {}),
            ...(workersCursor ? { cursor: workersCursor } : {}),
            ...(limit !== undefined ? { limit } : {})
          })
          if (requiresWorkerPage && !response.result.page) {
            const message =
              'The connected Orca runtime did not return paged worker results for the requested flags.'
            if (workersCursor) {
              throw new RuntimeClientError('incompatible_runtime', message)
            }
            return {
              ok: false as const,
              scope,
              warning: `Could not read workers: ${message}`
            }
          }
          return { ok: true as const, scope, result: response.result }
        } catch (error) {
          if (
            error instanceof RuntimeClientError &&
            (error.code === 'invalid_argument' ||
              (workersCursor && error.code === 'incompatible_runtime'))
          ) {
            throw error
          }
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
    const worktreeHostScope = recomputeWorktreeHostScope(
      psResponse.result.hostScope,
      visibleWorktrees,
      eligibleWorktrees,
      psResponse.result.worktrees.length
    )
    const scopedHostHolder = { hostScope: worktreeHostScope }
    await annotateOmittedHostScope(scopedHostHolder)
    const worktreeTotalIsUpperBound = Boolean(psResponse.result.truncated)
    const worktreeTotalCount = worktreeTotalIsUpperBound
      ? Math.max(eligibleWorktrees.length, psResponse.result.totalCount - excludedWorktreeCount)
      : eligibleWorktrees.length
    const worktreeTruncated =
      worktreeTotalIsUpperBound || visibleWorktrees.length < eligibleWorktrees.length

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
        warnings.push(...rewriteWorkerListWarnings(projected.warnings, workerNextCursor))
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
        ...(worktreeTotalIsUpperBound ? { totalCountIsUpperBound: true as const } : {}),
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
          worktreeTotalIsUpperBound,
          worktreeTruncated,
          worktreeHostScope: scopedHostHolder.hostScope,
          workers: workerRows,
          workersAvailable: workersOutcome.ok,
          workersHasCursor: Boolean(workersCursor),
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
