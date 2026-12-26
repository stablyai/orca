// `orca worktree ps --since`: this computer's workspaces and every paired server's, in one list, each
// row naming the bot it is under even when that bot lives here and the workspace on a server (its
// parent on another machine, joined by each host's own installationId).
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type {
  RuntimeWorktreePsResult,
  RuntimeWorktreePsSummary
} from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { nameBotOwners } from '../../shared/bots/workspaces/bot-workspace-owner'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { getDefaultUserDataPath } from '../runtime/profile/metadata'
import { RuntimeClient } from '../runtime/client'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WithAnnotatedHostScope } from '../hosts/omitted-host-scope-selectors'

/** A paired host enriches `--since`; it must never hold the local listing open. */
export const WORKTREE_PS_PAIRED_READ_TIMEOUT_MS = 500

/** How long a reader that already has its answer still waits for the other servers. */
export const PAIRED_ROWS_SETTLE_MS = 15_000

type PsParams = { limit?: number; includeAgentWait?: true }

type WorktreePsClient = {
  call(
    method: 'worktree.ps',
    params: PsParams
  ): Promise<RuntimeRpcSuccess<WithAnnotatedHostScope<RuntimeWorktreePsResult>>>
}

export type PairedWorktreePsClient = {
  call(
    method: 'worktree.ps',
    params: PsParams,
    options?: { signal?: AbortSignal }
  ): Promise<RuntimeRpcSuccess<RuntimeWorktreePsResult>>
}

export type NamedPairedRows = {
  rows: RuntimeWorktreePsSummary[]
  /** Hosts with rows missing: they failed, sent a cut-off list, or were still answering at the end. */
  unreadHostIds: ExecutionHostId[]
}

export type ServerRowsDependencies = {
  findEnvironmentId: (environmentId: string) => Promise<string | null>
  createClient: (environmentId: string) => PairedWorktreePsClient
}

const serverRowsDependencies: ServerRowsDependencies = {
  findEnvironmentId: async (environmentId) =>
    (await listEnvironments(getDefaultUserDataPath())).find(
      (environment) => environment.id === environmentId
    )?.id ?? null,
  createClient: (environmentId) => new RuntimeClient(undefined, undefined, null, environmentId)
}

export async function serverRows(
  hostId: ExecutionHostId,
  params: PsParams,
  signal: AbortSignal,
  dependencies = serverRowsDependencies
): Promise<RuntimeWorktreePsResult | null> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return null
  }
  const environmentId = await dependencies.findEnvironmentId(host.environmentId)
  if (!environmentId || signal.aborted) {
    return null
  }
  const server = dependencies.createClient(environmentId)
  // An unreachable server stays listed as not covered.
  const reply = await server.call('worktree.ps', params, { signal }).catch(() => null)
  if (!reply) {
    return null
  }
  // A server names its own rows local; here they are that server's.
  return {
    ...reply.result,
    worktrees: reply.result.worktrees.map((row) => ({ ...row, hostId }))
  }
}

async function readWithinPairedServerBudget<T>(
  read: (signal: AbortSignal) => Promise<T>
): Promise<T | null> {
  const controller = new AbortController()
  let timeout: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<null>((resolve) => {
    timeout = setTimeout(() => {
      controller.abort()
      resolve(null)
    }, WORKTREE_PS_PAIRED_READ_TIMEOUT_MS)
  })
  try {
    return await Promise.race([read(controller.signal), expired])
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Paired servers' rows for a reader looking for named workspaces: waits while `foundIn(rows)` is
 * 'none', stops at 'all', and at 'maybe-ambiguous' gives the other servers until the settle time.
 */
export async function readPairedRowsUntilFound(
  hostIds: readonly ExecutionHostId[],
  params: PsParams,
  foundIn: (rows: RuntimeWorktreePsSummary[]) => 'none' | 'maybe-ambiguous' | 'all',
  readRows: typeof serverRows = serverRows
): Promise<NamedPairedRows> {
  const controller = new AbortController()
  const rows: RuntimeWorktreePsSummary[] = []
  const unread = new Set(hostIds)
  let settleTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      let settleTimeOver = false
      const stopWhenFound = () => {
        const found = foundIn(rows)
        if (found === 'all' || (found === 'maybe-ambiguous' && settleTimeOver)) {
          resolve()
        }
      }
      settleTimer = setTimeout(() => {
        settleTimeOver = true
        stopWhenFound()
      }, PAIRED_ROWS_SETTLE_MS)
      Promise.all(
        hostIds.map(async (hostId) => {
          const read = await readRows(hostId, params, controller.signal)
          rows.push(...(read?.worktrees ?? []))
          if (read && !read.truncated) {
            unread.delete(hostId)
          }
          stopWhenFound()
        })
      ).then(() => resolve(), reject)
    })
    return { rows: [...rows], unreadHostIds: [...unread] }
  } finally {
    clearTimeout(settleTimer)
    controller.abort()
  }
}

/** The local list plus each paired server it leaves out; servers that can't answer stay uncovered. */
export async function readWorktreePsAcrossServers(
  client: WorktreePsClient,
  params: PsParams,
  readRows: typeof serverRows = serverRows
): Promise<RuntimeRpcSuccess<WithAnnotatedHostScope<RuntimeWorktreePsResult>>> {
  const local = await client.call('worktree.ps', params)
  const result = local.result
  const omitted = result.hostScope?.omittedHostIds ?? []
  const servers = await Promise.all(
    omitted.map(async (hostId) => ({
      hostId,
      rows: await readWithinPairedServerBudget((signal) => readRows(hostId, params, signal))
    }))
  )
  const reached = servers.flatMap((server) => {
    const host = parseExecutionHostId(server.hostId)
    return server.rows && host?.kind === 'runtime'
      ? [{ hostId: server.hostId, environmentId: host.environmentId, rows: server.rows }]
      : []
  })
  const merged = {
    ...result,
    worktrees: nameBotOwners([
      { rows: result.worktrees, installationId: result.installationId },
      ...reached.map((server) => ({
        rows: server.rows.worktrees,
        environmentId: server.environmentId,
        installationId: server.rows.installationId
      }))
    ]),
    totalCount:
      result.totalCount + reached.reduce((sum, server) => sum + server.rows.totalCount, 0),
    truncated: result.truncated || reached.some((server) => server.rows.truncated),
    ...(result.hostScope
      ? {
          hostScope: {
            hostIds: [...result.hostScope.hostIds, ...reached.map((server) => server.hostId)],
            omittedHostIds: omitted.filter(
              (hostId) => !reached.some((server) => server.hostId === hostId)
            )
          }
        }
      : {})
  }
  return { ...local, result: merged }
}
