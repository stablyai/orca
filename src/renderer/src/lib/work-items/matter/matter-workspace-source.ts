/** Local patch (item 188): shared creator-side helpers for opening a Matter issue in the composer. */
import { buildMatterWorkspaceSource } from '#shared/new-workspace/workspace-source'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import type { MatterIssue } from '#shared/matter/matter-types'

/** taskSourceContext for one Matter issue; keeps the host/account fields of the source context when present. */
export function buildMatterIssueSourceContext(
  issue: Pick<MatterIssue, 'id' | 'projectId' | 'workspaceId'>,
  base: TaskSourceContext | null | undefined
): TaskSourceContext | null {
  return normalizeTaskSourceContext({
    ...(base ?? {
      kind: 'task-source' as const,
      provider: 'matter' as const,
      projectId: issue.projectId ?? 'matter',
      hostId: 'local' as const
    }),
    projectId: issue.projectId ?? base?.projectId ?? 'matter',
    providerIdentity: {
      provider: 'matter',
      issueId: issue.id || null,
      projectId: issue.projectId ?? null,
      workspaceId: issue.workspaceId || null,
      baseUrl:
        base?.providerIdentity?.provider === 'matter'
          ? (base.providerIdentity.baseUrl ?? null)
          : null
    }
  })
}

export function buildMatterComposerSeed(
  issue: Pick<MatterIssue, 'id' | 'projectId' | 'workspaceId' | 'title' | 'url'>,
  base: TaskSourceContext | null | undefined
) {
  return {
    linkedWorkItem: buildMatterWorkspaceSource(issue),
    taskSourceContext: buildMatterIssueSourceContext(issue, base),
    prefilledName: issue.title,
    telemetrySource: 'sidebar' as const
  }
}
