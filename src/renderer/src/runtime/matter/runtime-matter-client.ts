/** Local patch (item 188): renderer -> host calls for the built-in Matter task source. */
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { MatterConnectionStatus } from '#shared/matter/matter-types'
import type {
  MatterConnectResult,
  MatterIssueDetailResult,
  MatterIssueListResult,
  MatterProjectListResult
} from '#shared/rpc-contract/matter/matter-rpc-results'

type MatterSource = RuntimeClientTarget | TaskSourceContext | null | undefined

function targetOf(source: MatterSource): RuntimeClientTarget {
  if (!source) {
    return { kind: 'local' }
  }
  return source.kind === 'task-source' ? taskSourceRuntimeTarget(source) : source
}

export async function matterStatusForTarget(source: MatterSource): Promise<MatterConnectionStatus> {
  return callRuntimeRpc(targetOf(source), 'matter.status', undefined, { timeoutMs: 15_000 })
}

export async function matterStatus(source: MatterSource): Promise<MatterConnectionStatus> {
  return matterStatusForTarget(source)
}

export async function matterTestConnection(args: {
  baseUrl: string
  token: string
  source?: MatterSource
}): Promise<MatterConnectResult> {
  return callRuntimeRpc(
    targetOf(args.source),
    'matter.testConnection',
    { baseUrl: args.baseUrl, token: args.token },
    { timeoutMs: 20_000 }
  )
}

export async function matterClear(source?: MatterSource): Promise<{ ok: true }> {
  return callRuntimeRpc(targetOf(source), 'matter.clear', undefined, { timeoutMs: 15_000 })
}

export async function matterListIssues(
  args: {
    projectId?: string | null
    search?: string | null
    limit?: number
    cursor?: string | null
  },
  source?: MatterSource
): Promise<MatterIssueListResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.listIssues',
    {
      ...(args.projectId ? { projectId: args.projectId } : {}),
      ...(args.search ? { search: args.search } : {}),
      ...(args.limit !== undefined ? { limit: args.limit } : {}),
      ...(args.cursor ? { cursor: args.cursor } : {})
    },
    { timeoutMs: 30_000 }
  )
}

export async function matterGetIssue(
  issueId: string,
  options: { includeActivity?: boolean } = {},
  source?: MatterSource
): Promise<MatterIssueDetailResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.getIssue',
    { issueId, ...(options.includeActivity === false ? { includeActivity: false } : {}) },
    { timeoutMs: 30_000 }
  )
}

export async function matterListProjects(source?: MatterSource): Promise<MatterProjectListResult> {
  return callRuntimeRpc(targetOf(source), 'matter.listProjects', undefined, { timeoutMs: 20_000 })
}
