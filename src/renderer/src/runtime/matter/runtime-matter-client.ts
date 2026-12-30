/** Local patch (item 188): renderer -> host calls for the built-in Matter task source. */
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { taskSourceRuntimeTarget } from '@/lib/work-items/task-source-runtime-target'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import type { MatterConnectionStatus } from '#shared/matter/matter-types'
import type {
  MatterConnectResult,
  MatterIssueDetailResult,
  MatterIssueListResult,
  MatterIssueMutationResult,
  MatterMemberListResult,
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

export async function matterListMembers(source?: MatterSource): Promise<MatterMemberListResult> {
  return callRuntimeRpc(targetOf(source), 'matter.listMembers', undefined, { timeoutMs: 20_000 })
}

function writeId(): string {
  return createNonSecureContextUuid()
}

export async function matterCreateIssue(
  args: {
    title: string
    issueType: string
    projectId?: string | null
    md?: string | null
    priority?: string | null
    areas?: string[]
    labels?: string[]
    assignees?: string[]
    clientWriteId?: string
  },
  source?: MatterSource
): Promise<MatterIssueMutationResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.createIssue',
    {
      title: args.title,
      issueType: args.issueType,
      ...(args.projectId ? { projectId: args.projectId } : {}),
      ...(args.md !== undefined && args.md !== null ? { md: args.md } : {}),
      ...(args.priority !== undefined && args.priority !== null ? { priority: args.priority } : {}),
      ...(args.areas !== undefined ? { areas: args.areas } : {}),
      ...(args.labels !== undefined ? { labels: args.labels } : {}),
      ...(args.assignees !== undefined ? { assignees: args.assignees } : {}),
      clientWriteId: args.clientWriteId ?? writeId()
    },
    { timeoutMs: 30_000 }
  )
}

export async function matterUpdateIssue(
  args: {
    issueId: string
    baseRev: number
    patch: {
      title?: string
      issueType?: string
      priority?: string | null
      areas?: string[]
      labels?: string[]
      startDate?: string | null
      dueDate?: string | null
    }
  },
  source?: MatterSource
): Promise<MatterIssueMutationResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.updateIssue',
    { ...args, clientWriteId: writeId() },
    { timeoutMs: 30_000 }
  )
}

export async function matterUpdateContent(
  args: { issueId: string; baseContentRev: number; md: string },
  source?: MatterSource
): Promise<MatterIssueMutationResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.updateContent',
    { ...args, clientWriteId: writeId() },
    { timeoutMs: 30_000 }
  )
}

export async function matterSetStatus(
  args: { issueId: string; baseRev: number; status: string; noDeliverableReason?: string },
  source?: MatterSource
): Promise<MatterIssueMutationResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.setStatus',
    { ...args, clientWriteId: writeId() },
    { timeoutMs: 30_000 }
  )
}

export async function matterSetAssignees(
  args: { issueId: string; memberIds: string[] },
  source?: MatterSource
): Promise<MatterIssueMutationResult> {
  return callRuntimeRpc(
    targetOf(source),
    'matter.setAssignees',
    { ...args, clientWriteId: writeId() },
    { timeoutMs: 30_000 }
  )
}
