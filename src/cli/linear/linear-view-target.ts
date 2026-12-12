import { parseLinearCustomViewInput } from '../../shared/linear/links'
import type {
  LinearCustomViewModel,
  LinearCustomViewSummary
} from '../../shared/linear/project-types'
import { isLinearUuid } from '../../shared/linear/uuid'
import type { LinearConnectionStatus } from '../../shared/linear/workspace-types'
import { getOptionalStringFlag, getPresentNonBlankStringFlag } from '../arguments/flags'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export const LINEAR_VIEW_BACKEND_CAP = 50

const VIEW_MODELS: LinearCustomViewModel[] = ['issue', 'project']

export type ResolvedViewTarget = {
  /** A view UUID, or a slug that Linear's customView(id:) resolves the same way. */
  viewRef: string
  workspaceId: string
  rawInput: string
}

export type ResolvedView = {
  view: LinearCustomViewSummary
  response: Awaited<ReturnType<RuntimeClient['call']>>
}

export async function requireConnectedLinearStatus(
  client: RuntimeClient
): Promise<LinearConnectionStatus> {
  const statusResponse = await client.call<LinearConnectionStatus>('linear.status')
  const status = statusResponse.result
  if (!status.connected) {
    throw new RuntimeClientError(
      'linear_not_connected',
      'Linear is not connected on this Orca host. Connect it in Settings > Integrations > Linear, then retry.'
    )
  }
  return status
}

function requireKnownWorkspace(status: LinearConnectionStatus, workspaceId: string): string {
  const workspaces = status.workspaces ?? []
  const exists =
    workspaces.some((workspace) => workspace.id === workspaceId) ||
    // Older hosts report only the active workspace, with no workspace list.
    (workspaces.length === 0 && status.activeWorkspaceId === workspaceId)
  if (!exists) {
    throw new RuntimeClientError(
      'linear_invalid_workspace',
      `Unknown Linear workspace "${workspaceId}". Run \`orca linear team list --workspace all --json\` to see connected workspace IDs.`
    )
  }
  return workspaceId
}

/** Mirrors the runtime's default: a stored 'all' selection reads only the active workspace. */
function defaultWorkspaceId(status: LinearConnectionStatus): string | undefined {
  const workspaces = status.workspaces ?? []
  const isConnected = (id: string | null | undefined): id is string =>
    !!id && id !== 'all' && (workspaces.length === 0 || workspaces.some((ws) => ws.id === id))
  if (isConnected(status.selectedWorkspaceId)) {
    return status.selectedWorkspaceId
  }
  if (isConnected(status.activeWorkspaceId)) {
    return status.activeWorkspaceId
  }
  return workspaces[0]?.id
}

/** The workspace a list read covers: 'all', an explicit id, or the runtime's default. */
export function resolveViewListWorkspace(
  status: LinearConnectionStatus,
  explicitWorkspace: string | undefined
): string | undefined {
  if (explicitWorkspace === 'all') {
    return 'all'
  }
  return explicitWorkspace
    ? requireKnownWorkspace(status, explicitWorkspace)
    : defaultWorkspaceId(status)
}

export async function resolveViewTarget(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<ResolvedViewTarget> {
  const rawInput = getOptionalStringFlag(flags, 'id')
  const parsed = rawInput ? parseLinearCustomViewInput(rawInput) : null
  if (!rawInput || !parsed) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a Linear custom view UUID, slug, or https://linear.app/<org>/view/<id-or-slug> URL'
    )
  }

  const explicitWorkspace = getPresentNonBlankStringFlag(flags, 'workspace')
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
  // Linear matches slugs case-sensitively and stores them lowercase.
  const viewRef = isLinearUuid(parsed.viewIdOrSlug)
    ? parsed.viewIdOrSlug
    : parsed.viewIdOrSlug.toLowerCase()
  return { viewRef, workspaceId, rawInput }
}

function resolveConcreteWorkspaceId(
  status: LinearConnectionStatus,
  explicitWorkspace: string | undefined,
  organizationUrlKey: string | undefined
): string {
  if (explicitWorkspace) {
    return requireKnownWorkspace(status, explicitWorkspace)
  }

  const workspaces = status.workspaces ?? []
  if (organizationUrlKey) {
    const normalizedOrg = organizationUrlKey.toLowerCase()
    const matched = workspaces.find(
      (workspace) => workspace.organizationUrlKey?.toLowerCase() === normalizedOrg
    )
    if (matched) {
      return matched.id
    }
    // Legacy workspaces predate organizationUrlKey, so a lone one is the only candidate left.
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

  const fallback = workspaces.length === 1 ? workspaces[0].id : defaultWorkspaceId(status)
  if (!fallback) {
    throw new RuntimeClientError(
      'linear_invalid_workspace',
      'Could not pick a Linear workspace; pass --workspace <id> or a full https://linear.app/<org>/view/... URL.'
    )
  }
  return fallback
}

/** Linear reports an unknown view as a request error, not as a null view. */
function isViewNotFoundError(error: unknown): boolean {
  return error instanceof RuntimeClientError && error.message.includes('Entity not found')
}

export function viewNotFoundError(target: ResolvedViewTarget, detail = ''): RuntimeClientError {
  return new RuntimeClientError(
    'linear_not_found',
    `Linear custom view not found: ${target.rawInput}${detail}`,
    { viewId: target.viewRef, workspaceId: target.workspaceId }
  )
}

/** Runs a view read, giving Linear's unknown-view and wrong-model failures stable CLI errors. */
export async function readLinearView<T>(
  target: ResolvedViewTarget,
  read: () => Promise<T>,
  contentsModel?: LinearCustomViewModel
): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (isViewNotFoundError(error)) {
      throw viewNotFoundError(target)
    }
    if (
      contentsModel &&
      error instanceof RuntimeClientError &&
      error.message.includes('Custom view does not contain')
    ) {
      throw wrongViewModelError(target, contentsModel)
    }
    throw error
  }
}

/** Finds the view under the given models; the runtime returns null when the model differs. */
export async function findLinearView(
  client: RuntimeClient,
  target: ResolvedViewTarget,
  models: LinearCustomViewModel[] = VIEW_MODELS
): Promise<ResolvedView | null> {
  for (const model of models) {
    const response = await readLinearView(target, () =>
      client.call<LinearCustomViewSummary | null>('linear.getCustomView', {
        viewId: target.viewRef,
        model,
        workspaceId: target.workspaceId
      })
    )
    if (response.result) {
      return { view: response.result, response }
    }
  }
  return null
}

/**
 * Resolves the view's UUID for a contents read. A UUID is trusted as-is; a slug costs one lookup,
 * which also tells a wrong-model view apart from a missing one.
 */
export async function resolveViewIdForContents(
  client: RuntimeClient,
  target: ResolvedViewTarget,
  model: LinearCustomViewModel
): Promise<string> {
  if (isLinearUuid(target.viewRef)) {
    return target.viewRef
  }
  const found = await findLinearView(client, target, [model])
  if (!found) {
    throw wrongViewModelError(target, model)
  }
  return found.view.id
}

export function wrongViewModelError(
  target: ResolvedViewTarget,
  expected: LinearCustomViewModel
): RuntimeClientError {
  const other = expected === 'issue' ? 'project' : 'issue'
  return new RuntimeClientError(
    'invalid_argument',
    `Linear custom view ${target.rawInput} is not ${expected === 'issue' ? 'an issue' : 'a project'} view. Use \`orca linear view ${other}s\` instead.`,
    { viewId: target.viewRef, workspaceId: target.workspaceId }
  )
}
