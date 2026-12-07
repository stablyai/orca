// `orca bot context`: single-call orientation combining registered repos, active worktrees,
// supervised workers, and open bot items over parallel RPCs.
import type {
  RuntimeRepoList,
  RuntimeWorktreePsResult
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { callerChat } from '../automations/automation-caller-chat'
import {
  annotateOmittedHostScope,
  type WithAnnotatedHostScope
} from '../hosts/omitted-host-scope-selectors'
import { readWorktreePsAcrossServers } from '../workspaces/worktree-ps-fleet'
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const BOT_CONTEXT_HANDLERS: Record<string, CommandHandler> = {
  'bot context': async ({ flags, client, cwd, json }) => {
    const selector = getOptionalStringFlag(flags, 'bot')
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const here = flags.has('here')
    const all = flags.has('all')
    const includeRemote = flags.has('include-remote')
    const botId = selector ? (await findBot(client, selector)).id : undefined

    const readAcrossServers = includeRemote && !client.isRemote
    const psParams = limit !== undefined ? { limit } : {}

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
        ...(limit !== undefined ? { limit } : {})
      }),
      (async () => {
        try {
          const scope = await resolveWorkerListRunScope(flags, cwd, client)
          const response = await client.call<WorkerListResult>('orchestration.workerList', {
            paginate: true,
            run: scope.run,
            ...(includeRemote ? { includeRemote: true } : {}),
            ...(limit !== undefined ? { limit } : {})
          })
          return { ok: true as const, scope, result: response.result }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            ok: false as const,
            scope: { source: 'all' as const },
            warning: `Could not read workers: ${message}`
          }
        }
      })()
    ])

    await annotateOmittedHostScope(psResponse.result)
    const worktrees = psResponse.result.worktrees
      .filter((row) => !row.botHome && !row.isArchived)
      .map(projectWorktreePsTerminalVerdict)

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
      repos: reposResponse.result.repos.map((repo) => ({
        id: repo.id,
        displayName: repo.displayName,
        path: repo.path,
        ...(repo.kind ? { kind: repo.kind } : {}),
        ...(repo.worktreeBaseRef ? { worktreeBaseRef: repo.worktreeBaseRef } : {}),
        ...(typeof repo.hiddenAt === 'number' ? { hidden: true as const } : {})
      })),
      worktrees: {
        items: worktrees.map(summarizeWorktreeRow),
        totalCount: psResponse.result.totalCount,
        truncated: psResponse.result.truncated,
        ...(psResponse.result.hostScope ? { hostScope: psResponse.result.hostScope } : {})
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
          repos: reposResponse.result,
          worktrees,
          worktreeTotalCount: psResponse.result.totalCount,
          worktreeTruncated: psResponse.result.truncated,
          worktreeHostScope: psResponse.result.hostScope,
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
