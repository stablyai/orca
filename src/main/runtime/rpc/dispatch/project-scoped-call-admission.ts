// A project-scoped pairing's call (`ProjectScope`), once project-scoped-methods.ts listed its method
// and its params parsed. Each call is resolved here, against the host's own records, to the shared
// project it touches; the handler then runs on that resolution (the checkout pinned by id, every path
// symlink-free) and never re-reads a selector the caller chose. Lists and streams are kept to shared
// projects, and a stream ends once its project stops being shared.
import {
  isStreamingMethod,
  type RpcContext,
  type RpcMethod,
  type RpcStreamingMethod
} from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { ProjectScope } from '../callers/rpc-caller-scope'
import { projectScopedMethodRule, type ProjectScopedRule } from '../callers/project-scoped-methods'
import {
  endedWhenUnshared,
  PROJECT_SCOPE_REFUSAL,
  sharedClientEvents
} from './project-scoped-streams'
import {
  confineProjectLiteralPath,
  confineProjectReadPath,
  confinedWrite,
  type ConfinedPath
} from './project-scoped-paths'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceSelector } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'

type Admitted = { method: RpcMethod | RpcStreamingMethod; params: unknown }
type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

/** The repo, when it is shared with this pairing and lives on this host. */
function sharedRepoId(
  runtime: OrcaRuntimeService,
  allowed: ReadonlySet<string>,
  repoId: string
): string | null {
  if (!allowed.has(repoId)) {
    return null
  }
  const repo = runtime.requireStore().getRepo(repoId)
  return repo && getRepoExecutionHostId(repo) === 'local' ? repo.id : null
}

/** A `repo` param naming a shared project by id (bare or `id:`); names, paths and other hosts are refused. */
function sharedRepoSelector(
  runtime: OrcaRuntimeService,
  allowed: ReadonlySet<string>,
  params: Row
): string | null {
  const selector = params.repo
  if (typeof selector !== 'string') {
    return null
  }
  if (params.repoHostId !== undefined && params.repoHostId !== 'local') {
    return null
  }
  const repoId = selector.startsWith('id:') ? selector.slice(3) : selector
  return sharedRepoId(runtime, allowed, repoId)
}

type SharedCheckout = { selector: string; root: string; repoId: string }

/** The checkout `selector` names, when it belongs to a shared project on this host, pinned by its id. */
async function sharedCheckout(
  runtime: OrcaRuntimeService,
  allowed: ReadonlySet<string>,
  selector: unknown
): Promise<SharedCheckout | null> {
  // Floating and project-group folder workspaces are no one project's.
  if (
    typeof selector !== 'string' ||
    isFloatingWorkspaceSelector(selector) ||
    folderIdOfSelector(selector) !== undefined
  ) {
    return null
  }
  const resolve = (name: string) => runtime.resolveRuntimeFileTarget(name).catch(() => null)
  const target = await resolve(selector)
  if (!target || target.executionHostId !== 'local') {
    return null
  }
  const { worktree } = target
  if (
    getRepoIdFromWorktreeId(worktree.id) !== worktree.repoId ||
    !sharedRepoId(runtime, allowed, worktree.repoId)
  ) {
    return null
  }
  const pinned = `id:${worktree.id}`
  const again = await resolve(pinned)
  return again?.worktree.id === worktree.id &&
    again.worktree.path === worktree.path &&
    again.executionHostId === 'local'
    ? { selector: pinned, root: worktree.path, repoId: worktree.repoId }
    : null
}

type ConfinedPaths = { single: Map<string, ConfinedPath>; lists: Map<string, ConfinedPath[]> }

async function confinePaths(
  root: string,
  params: Row,
  rule: { paths?: readonly string[]; pathLists?: readonly string[] },
  confine: (root: string, path: string) => Promise<ConfinedPath | null>
): Promise<ConfinedPaths | null> {
  const single = new Map<string, ConfinedPath>()
  for (const field of rule.paths ?? []) {
    const value = params[field]
    if (value === undefined) {
      continue
    }
    const confined = typeof value === 'string' ? await confine(root, value) : null
    if (!confined) {
      return null
    }
    single.set(field, confined)
  }
  const lists = new Map<string, ConfinedPath[]>()
  for (const field of rule.pathLists ?? []) {
    const value = params[field]
    if (value === undefined) {
      continue
    }
    if (!Array.isArray(value)) {
      return null
    }
    const confined: ConfinedPath[] = []
    for (const path of value) {
      const one = typeof path === 'string' ? await confine(root, path) : null
      if (!one) {
        return null
      }
      confined.push(one)
    }
    lists.set(field, confined)
  }
  return { single, lists }
}

function pinnedParams(
  params: Row,
  checkout: SharedCheckout,
  paths: ConfinedPaths | null,
  extra: Row = {}
): Row {
  const pinned: Row = { ...params, ...extra, worktree: checkout.selector }
  for (const [field, confined] of paths?.single ?? []) {
    pinned[field] = confined.relativePath
  }
  for (const [field, confined] of paths?.lists ?? []) {
    pinned[field] = confined.map((path) => path.relativePath)
  }
  return pinned
}

/** A read answers only if every path still resolves to what admission confined after it ran. */
function rereadAfter(
  method: RpcMethod,
  checkout: SharedCheckout,
  rule: { paths?: readonly string[]; pathLists?: readonly string[] },
  admittedParams: Row
): RpcMethod {
  return {
    ...method,
    handler: async (params, context) => {
      const result = await method.handler(params, context)
      const again = await confinePaths(checkout.root, admittedParams, rule, confineProjectReadPath)
      const pinnedAgain = again ? pinnedParams(admittedParams, checkout, again) : null
      const ran: Row = isRow(params) ? params : {}
      const unchanged =
        pinnedAgain !== null &&
        [...(rule.paths ?? []), ...(rule.pathLists ?? [])].every(
          (field) => JSON.stringify(pinnedAgain[field]) === JSON.stringify(ran[field])
        )
      if (!unchanged) {
        throw new Error('path_not_found')
      }
      return result
    }
  }
}

/** `worktree.list` rows of shared projects only, its `limit` applied after filtering. */
function sharedWorktreeRows(method: RpcMethod, allowed: ReadonlySet<string>): RpcMethod {
  return {
    ...method,
    handler: async (params, context) => {
      const row: Row = isRow(params) ? params : {}
      const limit = typeof row.limit === 'number' ? row.limit : undefined
      const widened = limit === undefined ? params : { ...row, limit: Number.MAX_SAFE_INTEGER }
      const result = await method.handler(widened, context)
      if (!isRow(result) || !Array.isArray(result.worktrees)) {
        return result
      }
      const kept = result.worktrees.filter(
        (row) =>
          isRow(row) &&
          typeof row.id === 'string' &&
          typeof row.repoId === 'string' &&
          allowed.has(row.repoId) &&
          getRepoIdFromWorktreeId(row.id) === row.repoId
      )
      const page = limit === undefined ? kept : kept.slice(0, limit)
      return {
        ...result,
        worktrees: page,
        ...('totalCount' in result ? { totalCount: kept.length } : {}),
        ...('truncated' in result || page.length < kept.length
          ? { truncated: page.length < kept.length }
          : {})
      }
    }
  }
}

async function admitByRule<A extends Admitted>(
  runtime: OrcaRuntimeService,
  projects: ProjectScope,
  rule: ProjectScopedRule,
  admitted: A,
  connectionId: string | undefined
): Promise<A | null> {
  const allowed = new Set(projects.repoIds)
  const params: Row = isRow(admitted.params) ? admitted.params : {}
  const { method } = admitted
  switch (rule.kind) {
    case 'connection':
    case 'repo-list':
      return admitted
    case 'repo': {
      const repoId = sharedRepoSelector(runtime, allowed, params)
      return repoId ? { ...admitted, params: { ...params, repo: `id:${repoId}` } } : null
    }
    case 'worktree-list': {
      if (isStreamingMethod(method)) {
        return null
      }
      if (params.repo !== undefined) {
        const repoId = sharedRepoSelector(runtime, allowed, params)
        if (!repoId) {
          return null
        }
        return {
          ...admitted,
          method: sharedWorktreeRows(method, allowed),
          params: { ...params, repo: `id:${repoId}` }
        }
      }
      return { ...admitted, method: sharedWorktreeRows(method, allowed) }
    }
    case 'worktree':
    case 'read':
    case 'write': {
      const checkout = await sharedCheckout(runtime, allowed, params.worktree)
      if (!checkout) {
        return null
      }
      const reads = rule.kind === 'read'
      const paths = await confinePaths(
        checkout.root,
        params,
        rule,
        reads ? confineProjectReadPath : confineProjectLiteralPath
      )
      if (!paths) {
        return null
      }
      // Symlinks stay off whatever was asked or the host's setting; folder workspaces never match.
      const extra: Row = {}
      if ('followSymlinks' in params || rule.kind === 'read') {
        extra.followSymlinks = false
      }
      if ('matchFolderWorkspaces' in params) {
        extra.matchFolderWorkspaces = false
      }
      const pinned = pinnedParams(params, checkout, paths, extra)
      if (isStreamingMethod(method)) {
        return {
          ...admitted,
          method: endedWhenUnshared(method, projects, checkout.repoId),
          params: pinned
        }
      }
      const runs = reads ? rereadAfter(method, checkout, rule, params) : method
      const confined = rule.kind === 'write' ? confinedWrite(runs, paths) : runs
      return confined ? { ...admitted, method: confined, params: pinned } : null
    }
    case 'client-events':
      return isStreamingMethod(method)
        ? { ...admitted, method: sharedClientEvents(method, projects) }
        : null
    case 'own-subscription':
      return typeof params.subscriptionId === 'string' &&
        params.subscriptionId.startsWith(`${rule.prefix}${connectionId ?? 'inproc'}-`)
        ? admitted
        : null
  }
}

/** The call as it may run for this pairing, or a refusal that names nothing it cannot see. */
export async function admitProjectScopedCall<A extends Admitted>(
  runtime: OrcaRuntimeService,
  projects: ProjectScope,
  admitted: A,
  context: Pick<RpcContext, 'connectionId'> & { executionHost?: unknown }
): Promise<A | { refusal: string }> {
  const rule = projectScopedMethodRule(admitted.method.name)
  // Another host's execution is that host's to authorize; a project-scoped pairing never reaches it.
  if (!rule || (context.executionHost !== undefined && context.executionHost !== 'local')) {
    return { refusal: PROJECT_SCOPE_REFUSAL }
  }
  const answer = await admitByRule(runtime, projects, rule, admitted, context.connectionId).catch(
    () => null
  )
  return answer ?? { refusal: PROJECT_SCOPE_REFUSAL }
}
