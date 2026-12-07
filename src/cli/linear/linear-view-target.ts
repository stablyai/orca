import { parseLinearCustomViewInput } from '../../shared/linear/links'
import type {
  LinearCustomViewModel,
  LinearCustomViewSummary
} from '../../shared/linear/project-types'
import { isLinearUuid } from '../../shared/linear/uuid'
import type {
  LinearCollectionResult,
  LinearConnectionStatus
} from '../../shared/linear/workspace-types'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export const LINEAR_VIEW_BACKEND_CAP = 50

type CustomViewListRpcResponse = Awaited<ReturnType<RuntimeClient['call']>>

export type ResolvedViewTarget = {
  viewId: string
  workspaceId: string
  rawInput: string
  resolvedView?: LinearCustomViewSummary
  resolvedResponse?: CustomViewListRpcResponse
}

export async function requireConnectedLinearStatus(
  client: RuntimeClient
): Promise<LinearConnectionStatus> {
  const statusResponse = await client.call<LinearConnectionStatus>('linear.status')
  const status = statusResponse.result
  if (!status.connected) {
    throw new RuntimeClientError(
      'linear_not_connected',
      'Linear is not connected on this Orca host. Run `orca linear connect` or connect in Settings > Integrations > Linear.'
    )
  }
  return status
}

export function validateOptionalWorkspaceSelection(
  status: LinearConnectionStatus,
  explicitWorkspace: string | undefined
): string {
  const workspaces = status.workspaces ?? []
  if (explicitWorkspace === 'all') {
    return 'all'
  }
  if (explicitWorkspace) {
    const exists =
      workspaces.some((workspace) => workspace.id === explicitWorkspace) ||
      (workspaces.length === 0 && status.activeWorkspaceId === explicitWorkspace)
    if (!exists) {
      throw new RuntimeClientError(
        'linear_invalid_workspace',
        `Unknown Linear workspace "${explicitWorkspace}". Run \`orca linear team list --workspace all --json\` to see connected workspace IDs.`
      )
    }
    return explicitWorkspace
  }
  if (status.selectedWorkspaceId) {
    return status.selectedWorkspaceId
  }
  if (status.activeWorkspaceId) {
    return status.activeWorkspaceId
  }
  return workspaces[0]?.id ?? 'all'
}

export async function resolveViewTarget(
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  modelScope: LinearCustomViewModel | 'all'
): Promise<ResolvedViewTarget> {
  const rawInput = getRequiredStringFlag(flags, 'id')
  const parsed = parseLinearCustomViewInput(rawInput)
  if (!parsed) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a Linear custom view UUID, slug, or https://linear.app/<org>/view/<id-or-slug> URL'
    )
  }

  const explicitWorkspace = getOptionalStringFlag(flags, 'workspace')
  if (explicitWorkspace === 'all') {
    throw new RuntimeClientError(
      'linear_invalid_workspace',
      '--workspace all is not supported for a single custom view; pass a concrete workspace id'
    )
  }

  const status = await requireConnectedLinearStatus(client)
  const workspaceId = resolveConcreteWorkspaceId(
    status,
    explicitWorkspace,
    parsed.organizationUrlKey
  )

  if (isLinearUuid(parsed.viewIdOrSlug)) {
    return { viewId: parsed.viewIdOrSlug, workspaceId, rawInput }
  }

  const { match, response, truncated } = await resolveCustomViewSlug(
    client,
    parsed.viewIdOrSlug,
    workspaceId,
    modelScope
  )
  if (!match) {
    const suffix = truncated
      ? ` (lookup scanned only the ${LINEAR_VIEW_BACKEND_CAP} most recently updated views; pass the view UUID instead)`
      : ''
    throw new RuntimeClientError(
      'linear_not_found',
      `Linear custom view not found: ${rawInput}${suffix}`,
      { workspaceId, truncated }
    )
  }
  return {
    viewId: match.id,
    workspaceId,
    rawInput,
    resolvedView: match,
    resolvedResponse: response
  }
}

function resolveConcreteWorkspaceId(
  status: LinearConnectionStatus,
  explicitWorkspace: string | undefined,
  organizationUrlKey: string | undefined
): string {
  const workspaces = status.workspaces ?? []
  if (explicitWorkspace) {
    const exists =
      workspaces.some((workspace) => workspace.id === explicitWorkspace) ||
      (workspaces.length === 0 && status.activeWorkspaceId === explicitWorkspace)
    if (!exists) {
      throw new RuntimeClientError(
        'linear_invalid_workspace',
        `Unknown Linear workspace "${explicitWorkspace}". Run \`orca linear team list --workspace all --json\` to see connected workspace IDs.`
      )
    }
    return explicitWorkspace
  }

  if (organizationUrlKey) {
    const normalizedOrg = organizationUrlKey.toLowerCase()
    const matched = workspaces.find(
      (workspace) => workspace.organizationUrlKey?.toLowerCase() === normalizedOrg
    )
    if (matched) {
      return matched.id
    }
    const workspacesMissingOrgKey = workspaces.filter((workspace) => !workspace.organizationUrlKey)
    if (workspacesMissingOrgKey.length === 1) {
      return workspacesMissingOrgKey[0].id
    }
    if (
      workspaces.length === 0 &&
      (!status.viewer?.organizationUrlKey ||
        status.viewer.organizationUrlKey.toLowerCase() === normalizedOrg) &&
      status.activeWorkspaceId
    ) {
      return status.activeWorkspaceId
    }
    throw new RuntimeClientError(
      'linear_invalid_workspace',
      `No connected Linear workspace matches organization "${organizationUrlKey}". Pass --workspace <id>.`
    )
  }

  if (workspaces.length === 1) {
    return workspaces[0].id
  }
  if (status.selectedWorkspaceId && status.selectedWorkspaceId !== 'all') {
    return status.selectedWorkspaceId
  }
  if (status.activeWorkspaceId) {
    return status.activeWorkspaceId
  }
  throw new RuntimeClientError(
    'linear_invalid_workspace',
    'Multiple Linear workspaces are connected; pass --workspace <id> or a full https://linear.app/<org>/view/... URL.'
  )
}

async function resolveCustomViewSlug(
  client: RuntimeClient,
  token: string,
  workspaceId: string,
  modelScope: LinearCustomViewModel | 'all'
): Promise<{
  match: LinearCustomViewSummary | null
  response?: CustomViewListRpcResponse
  truncated: boolean
}> {
  const models: LinearCustomViewModel[] = modelScope === 'all' ? ['issue', 'project'] : [modelScope]
  const normalizedToken = token.toLowerCase()
  const trailingSlug = extractTrailingSlugSegment(normalizedToken)
  let truncated = false

  for (const model of models) {
    const response = await client.call<LinearCollectionResult<LinearCustomViewSummary>>(
      'linear.listCustomViews',
      {
        model,
        limit: LINEAR_VIEW_BACKEND_CAP,
        workspaceId
      }
    )
    if (response.result.hasMore === true) {
      truncated = true
    }
    const match = response.result.items.find((view) => {
      if (view.id.toLowerCase() === normalizedToken) {
        return true
      }
      const viewSlug = (view.slugId ?? extractViewSlugFromUrl(view.url))?.toLowerCase()
      if (!viewSlug) {
        return false
      }
      return viewSlug === normalizedToken || (trailingSlug !== null && viewSlug === trailingSlug)
    })
    if (match) {
      return { match, response, truncated }
    }
  }
  return { match: null, truncated }
}

function extractTrailingSlugSegment(token: string): string | null {
  const lastDash = token.lastIndexOf('-')
  if (lastDash === -1 || lastDash === token.length - 1) {
    return null
  }
  const suffix = token.slice(lastDash + 1)
  return /^[a-f0-9]{8,}$/.test(suffix) ? suffix : null
}

function extractViewSlugFromUrl(url: string | undefined): string | null {
  if (!url) {
    return null
  }
  const match = /\/view\/([^/?#]+)\/?$/.exec(url)
  if (!match?.[1]) {
    return null
  }
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}
