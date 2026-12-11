import {
  validateChartBlueprint,
  type ChartValidationResult
} from '../../../../../../shared/orchestration/charts/chart-graph-validation'
import type { OrchestrationChartBlueprint } from '../../../../../../shared/orchestration/charts/chart-schema'
import { isValidChartSlug } from '../../../../../../shared/orchestration/charts/chart-slug'
import {
  ChartDeleteParams,
  ChartGetParams,
  ChartListParams,
  ChartSaveParams
} from '../../../../../../shared/rpc-contract/orchestration/orchestration-charts-params'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  deleteRepoChart,
  listRepoCharts,
  readRepoChart,
  writeRepoChart,
  type RepoChartWarning
} from '../../../../orchestration/charts/repo-chart-file-store'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { isPersonCaller } from '../access/worker-approval-access'

type ResolvedChartWorkspace =
  | { kind: 'local'; rootPath: string; projectId: string }
  | { kind: 'remote'; warning: string }

function requireChartOwner({ ctx }: { ctx: RpcContext }): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'owner_required',
      'Use Orca to create, edit, or delete orchestration charts.'
    )
  }
}

async function resolveChartWorkspace(
  runtime: Pick<OrcaRuntimeService, 'showTerminalWorkspaceLaunchScope'>,
  worktree: string
): Promise<ResolvedChartWorkspace> {
  const scope = await runtime.showTerminalWorkspaceLaunchScope(worktree)
  if (scope.connectionId !== null) {
    return {
      kind: 'remote',
      warning:
        'Project-local .orca/orchestration/*.yaml charts are unavailable on remote SSH workspaces from the local runtime.'
    }
  }
  if (!scope.path.trim()) {
    throw new OrchestrationError(
      'invalid_workspace',
      'Selected workspace does not have a local directory for project charts.'
    )
  }
  return {
    kind: 'local',
    rootPath: scope.path,
    projectId: scope.repo?.id ?? scope.id
  }
}

async function findProjectChart(
  rootPath: string,
  projectId: string,
  lookup: { id?: string; slug?: string }
): Promise<OrchestrationChartBlueprint | null> {
  if (lookup.slug && isValidChartSlug(lookup.slug)) {
    const direct = await readRepoChart(rootPath, lookup.slug, projectId)
    if (direct) {
      return direct
    }
  }
  if (lookup.id || lookup.slug) {
    const listed = await listRepoCharts(rootPath, projectId)
    const match = listed.charts.find(
      (chart) =>
        (lookup.id !== undefined && chart.id === lookup.id) ||
        (lookup.slug !== undefined && chart.slug === lookup.slug)
    )
    if (match) {
      return match
    }
  }
  return null
}

export const ORCHESTRATION_CHART_CRUD_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chartList',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {} },
    params: ChartListParams,
    handler: async (params, { runtime }) => {
      const db = runtime.getOrchestrationDb()
      const charts: OrchestrationChartBlueprint[] = []
      const warnings: RepoChartWarning[] = []
      if (params.worktree?.trim()) {
        const workspace = await resolveChartWorkspace(runtime, params.worktree.trim())
        if (workspace.kind === 'remote') {
          warnings.push({ file: '.orca/orchestration', message: workspace.warning })
        } else {
          const repoCharts = await listRepoCharts(workspace.rootPath, workspace.projectId)
          charts.push(...repoCharts.charts)
          warnings.push(...repoCharts.warnings)
        }
      }
      if (params.includeProfile !== false) {
        charts.push(...db.listProfileCharts().map((entry) => entry.blueprint))
      }
      return { charts, warnings }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartGet',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {} },
    params: ChartGetParams,
    handler: async (
      params,
      { runtime }
    ): Promise<{
      chart: OrchestrationChartBlueprint
      validation: ChartValidationResult
    }> => {
      const id = params.id?.trim()
      const slug = params.slug?.trim()
      const key = id || slug
      if (!key) {
        throw new OrchestrationError('invalid_params', 'Provide a chart id or slug.')
      }

      let found: OrchestrationChartBlueprint | null = null
      if (params.scope === 'project') {
        if (!params.worktree?.trim()) {
          throw new OrchestrationError('invalid_params', 'Project charts require --worktree.')
        }
        const workspace = await resolveChartWorkspace(runtime, params.worktree.trim())
        if (workspace.kind === 'remote') {
          throw new OrchestrationError('unsupported_remote_workspace', workspace.warning)
        }
        found = await findProjectChart(workspace.rootPath, workspace.projectId, { id, slug })
      } else if (params.scope === 'profile') {
        const db = runtime.getOrchestrationDb()
        found =
          (id ? db.getProfileChart({ id })?.blueprint : null) ??
          (slug ? db.getProfileChart({ slug })?.blueprint : null) ??
          null
      } else {
        if (params.worktree?.trim()) {
          const workspace = await resolveChartWorkspace(runtime, params.worktree.trim())
          if (workspace.kind === 'local') {
            found = await findProjectChart(workspace.rootPath, workspace.projectId, { id, slug })
          }
        }
        if (!found) {
          const db = runtime.getOrchestrationDb()
          found =
            (id ? db.getProfileChart({ id })?.blueprint : null) ??
            (slug ? db.getProfileChart({ slug })?.blueprint : null) ??
            null
        }
      }

      if (!found) {
        throw new OrchestrationError('not_found', `Orchestration chart "${key}" was not found.`)
      }
      return {
        chart: found,
        validation: validateChartBlueprint(found)
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartSave',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartOwner },
    params: ChartSaveParams,
    handler: async (
      params,
      { runtime }
    ): Promise<{
      saved: boolean
      blueprint: OrchestrationChartBlueprint
      validation: ChartValidationResult
    }> => {
      const candidate: OrchestrationChartBlueprint = {
        ...params.blueprint,
        updatedAt: new Date().toISOString()
      }
      const validation = validateChartBlueprint(candidate)
      if (params.validateOnly) {
        return { saved: false, blueprint: candidate, validation }
      }
      if (!validation.valid) {
        throw new OrchestrationError(
          'invalid_chart',
          validation.errors[0]?.message ?? 'Chart validation failed.',
          { validation }
        )
      }

      if (candidate.scope === 'project') {
        if (!params.worktree?.trim()) {
          throw new OrchestrationError(
            'invalid_params',
            'Saving a project-scoped chart requires --worktree.'
          )
        }
        const workspace = await resolveChartWorkspace(runtime, params.worktree.trim())
        if (workspace.kind === 'remote') {
          throw new OrchestrationError('unsupported_remote_workspace', workspace.warning)
        }
        const written = await writeRepoChart(workspace.rootPath, candidate, workspace.projectId)
        return { saved: true, blueprint: written, validation }
      }

      const db = runtime.getOrchestrationDb()
      const saved = db.saveProfileChart(candidate)
      return { saved: true, blueprint: saved.blueprint, validation }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.chartDelete',
    permission: 'workspace',
    share: 'not-shared',
    access: { kind: 'localOnly', targets: {}, rule: requireChartOwner },
    params: ChartDeleteParams,
    handler: async (
      params,
      { runtime }
    ): Promise<{
      deleted: boolean
      scope: 'profile' | 'project'
    }> => {
      const id = params.id?.trim()
      const slug = params.slug?.trim()
      const key = id || slug
      if (!key) {
        throw new OrchestrationError('invalid_params', 'Provide a chart id or slug to delete.')
      }

      if (params.scope === 'project') {
        if (!params.worktree?.trim()) {
          throw new OrchestrationError(
            'invalid_params',
            'Deleting a project-scoped chart requires --worktree.'
          )
        }
        const workspace = await resolveChartWorkspace(runtime, params.worktree.trim())
        if (workspace.kind === 'remote') {
          throw new OrchestrationError('unsupported_remote_workspace', workspace.warning)
        }
        let targetSlug = slug
        if (!targetSlug && id) {
          const match = (await listRepoCharts(workspace.rootPath, workspace.projectId)).charts.find(
            (chart) => chart.id === id
          )
          targetSlug = match?.slug ?? (isValidChartSlug(id) ? id : undefined)
        }
        const deleted = targetSlug ? await deleteRepoChart(workspace.rootPath, targetSlug) : false
        return { deleted, scope: 'project' }
      }

      const db = runtime.getOrchestrationDb()
      const deleted =
        (id ? db.deleteProfileChart({ id }) : false) ||
        (slug ? db.deleteProfileChart({ slug }) : false)
      return { deleted, scope: 'profile' }
    }
  })
]
