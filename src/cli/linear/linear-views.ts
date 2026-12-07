import type { LinearIssue } from '../../shared/linear/issue-types'
import { LINEAR_ISSUE_LIST_MAX } from '../../shared/linear/issue-read-limits'
import { linearPriorityLabel } from '../../shared/linear/priority-label'
import type {
  LinearCustomViewModel,
  LinearCustomViewSummary,
  LinearProjectSummary
} from '../../shared/linear/project-types'
import type { LinearCollectionResult } from '../../shared/linear/workspace-types'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatLinearViewIssues,
  formatLinearViewList,
  formatLinearViewProjects,
  formatLinearViewShow,
  normalizeViewWorkspaceErrors,
  printLinearViewWarnings,
  type LinearViewIssuesResult,
  type LinearViewListResult,
  type LinearViewProjectsResult
} from './linear-view-format'
import {
  LINEAR_VIEW_BACKEND_CAP,
  requireConnectedLinearStatus,
  resolveViewTarget,
  validateOptionalWorkspaceSelection
} from './linear-view-target'

export const LINEAR_VIEW_HANDLERS: Record<string, CommandHandler> = {
  'linear view list': async ({ flags, client, json }) => {
    const model = getViewModelListFlag(flags)
    const requestedLimit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const effectiveLimit = Math.min(
      requestedLimit ?? LINEAR_VIEW_BACKEND_CAP,
      LINEAR_VIEW_BACKEND_CAP
    )
    const explicitWorkspace = getOptionalStringFlag(flags, 'workspace')
    const status = await requireConnectedLinearStatus(client)
    const resolvedWorkspaceId = validateOptionalWorkspaceSelection(status, explicitWorkspace)

    const models: LinearCustomViewModel[] = model === 'all' ? ['issue', 'project'] : [model]
    const responses = await Promise.all(
      models.map((entryModel) =>
        client.call<LinearCollectionResult<LinearCustomViewSummary>>('linear.listCustomViews', {
          model: entryModel,
          limit: effectiveLimit,
          workspaceId: explicitWorkspace
        })
      )
    )

    const views = responses.flatMap((response) => response.result.items)
    views.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''))
    let hasMore = responses.some((response) => response.result.hasMore === true)
    if (views.length > effectiveLimit) {
      views.length = effectiveLimit
      hasMore = true
    }
    const workspaceErrors = normalizeViewWorkspaceErrors(
      responses.flatMap((response) => response.result.errors ?? [])
    )
    const result: LinearViewListResult = {
      views,
      truncated: hasMore,
      meta: {
        model,
        limit: effectiveLimit,
        returned: views.length,
        hasMore,
        workspaceId: resolvedWorkspaceId,
        partial: workspaceErrors.length > 0,
        workspaceErrors
      }
    }
    const response = { ...responses[0], result }
    if (!json) {
      printLinearViewWarnings(workspaceErrors)
    }
    printResult(response, json, formatLinearViewList)
  },

  'linear view show': async ({ flags, client, json }) => {
    const explicitModel = getOptionalViewModelFlag(flags)
    const target = await resolveViewTarget(flags, client, explicitModel ?? 'all')
    if (target.resolvedView && target.resolvedResponse) {
      printResult(
        { ...target.resolvedResponse, result: { view: target.resolvedView } },
        json,
        formatLinearViewShow
      )
      return
    }

    const models: LinearCustomViewModel[] = explicitModel ? [explicitModel] : ['issue', 'project']
    for (const model of models) {
      const response = await client.call<LinearCustomViewSummary | null>('linear.getCustomView', {
        viewId: target.viewId,
        model,
        workspaceId: target.workspaceId
      })
      if (response.result) {
        printResult({ ...response, result: { view: response.result } }, json, formatLinearViewShow)
        return
      }
    }

    throw new RuntimeClientError(
      'linear_not_found',
      `Linear custom view not found: ${target.rawInput}`,
      {
        viewId: target.viewId,
        workspaceId: target.workspaceId
      }
    )
  },

  'linear view issues': async ({ flags, client, json }) => {
    const requestedLimit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const effectiveLimit = Math.min(requestedLimit ?? LINEAR_ISSUE_LIST_MAX, LINEAR_ISSUE_LIST_MAX)
    const target = await resolveViewTarget(flags, client, 'issue')
    const response = await client.call<LinearCollectionResult<LinearIssue>>(
      'linear.listCustomViewIssues',
      {
        viewId: target.viewId,
        limit: effectiveLimit,
        workspaceId: target.workspaceId
      }
    )
    const issues = response.result.items.map((issue) => ({
      ...issue,
      priorityLabel: linearPriorityLabel(issue.priority)
    }))
    const hasMore = response.result.hasMore === true
    const workspaceErrors = normalizeViewWorkspaceErrors(response.result.errors ?? [])
    const result: LinearViewIssuesResult = {
      viewId: target.viewId,
      workspaceId: target.workspaceId,
      issues,
      truncated: hasMore,
      meta: {
        limit: effectiveLimit,
        returned: issues.length,
        hasMore,
        workspaceId: target.workspaceId,
        partial: workspaceErrors.length > 0,
        workspaceErrors
      }
    }
    if (!json) {
      printLinearViewWarnings(workspaceErrors)
    }
    printResult({ ...response, result }, json, formatLinearViewIssues)
  },

  'linear view projects': async ({ flags, client, json }) => {
    const requestedLimit = getOptionalPositiveIntegerFlag(flags, 'limit')
    const effectiveLimit = Math.min(
      requestedLimit ?? LINEAR_VIEW_BACKEND_CAP,
      LINEAR_VIEW_BACKEND_CAP
    )
    const target = await resolveViewTarget(flags, client, 'project')
    const response = await client.call<LinearCollectionResult<LinearProjectSummary>>(
      'linear.listCustomViewProjects',
      {
        viewId: target.viewId,
        limit: effectiveLimit,
        workspaceId: target.workspaceId
      }
    )
    const projects = response.result.items
    const hasMore = response.result.hasMore === true
    const workspaceErrors = normalizeViewWorkspaceErrors(response.result.errors ?? [])
    const result: LinearViewProjectsResult = {
      viewId: target.viewId,
      workspaceId: target.workspaceId,
      projects,
      truncated: hasMore,
      meta: {
        limit: effectiveLimit,
        returned: projects.length,
        hasMore,
        workspaceId: target.workspaceId,
        partial: workspaceErrors.length > 0,
        workspaceErrors
      }
    }
    if (!json) {
      printLinearViewWarnings(workspaceErrors)
    }
    printResult({ ...response, result }, json, formatLinearViewProjects)
  }
}

function getViewModelListFlag(flags: Map<string, string | boolean>): LinearCustomViewModel | 'all' {
  const value = getOptionalStringFlag(flags, 'model')
  if (value === undefined || value === 'all' || value === 'issue' || value === 'project') {
    return value ?? 'all'
  }
  throw new RuntimeClientError('invalid_argument', '--model must be issue, project, or all')
}

function getOptionalViewModelFlag(
  flags: Map<string, string | boolean>
): LinearCustomViewModel | undefined {
  const value = getOptionalStringFlag(flags, 'model')
  if (value === undefined || value === 'issue' || value === 'project') {
    return value
  }
  throw new RuntimeClientError('invalid_argument', '--model must be issue or project')
}
