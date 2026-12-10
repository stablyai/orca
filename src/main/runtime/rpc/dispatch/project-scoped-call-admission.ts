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
  checkoutExclusions,
  confineProjectLiteralPath,
  confineProjectReadPath,
  confineProjectWritePath,
  confinedWrite
} from './project-scoped-paths'
import {
  confinePaths,
  pinnedParams,
  refusedRowsRestored,
  type ConfinedPaths
} from './project-scoped-path-params'
import type { ConfinedPath } from './project-scoped-paths'
import { sharedWorktreeRows } from './project-scoped-worktree-list'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isFloatingWorkspaceSelector } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'

type Admitted = { method: RpcMethod | RpcStreamingMethod; params: unknown }
type Row = Record<string, unknown>

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

/** The repo, when it is shared with this pairing and lives on this host. */
export function sharedRepoId(
  runtime: OrcaRuntimeService,
  allowed: ReadonlySet<string>,
  repoId: string
): string | null {
  if (!allowed.has(repoId)) {
    return null
  }
  const store = runtime.requireStore()
  const repo = store.getRepoForHost
    ? store.getRepoForHost(repoId, 'local')
    : store.getRepos().find((row) => row.id === repoId && getRepoExecutionHostId(row) === 'local')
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

const relativePathOf = (path: ConfinedPath | null | undefined) => path?.relativePath ?? null

/** A read answers only if every path still resolves to what admission confined after it ran; in a
 *  one-row-per-path answer, only the changed path's row is refused. */
function rereadAfter(
  method: RpcMethod,
  checkout: SharedCheckout,
  rule: { paths?: readonly string[]; pathLists?: readonly string[]; rowPerPath?: string },
  admittedParams: Row,
  admitted: ConfinedPaths
): RpcMethod {
  return {
    ...method,
    handler: async (params, context) => {
      const result = await method.handler(params, context)
      const again = await confinePaths(checkout.root, admittedParams, rule, confineProjectReadPath)
      if (!again) {
        throw new Error('path_not_found')
      }
      const singleUnchanged = [...admitted.single].every(
        ([field, path]) => relativePathOf(again.single.get(field)) === path.relativePath
      )
      const changedAt = (field: string) => {
        const before = admitted.lists.get(field) ?? []
        const after = again.lists.get(field) ?? []
        return before.map(
          (path, index) =>
            after.length !== before.length || relativePathOf(after[index]) !== relativePathOf(path)
        )
      }
      const listsUnchanged = [...admitted.lists.keys()]
        .filter((field) => field !== rule.rowPerPath)
        .every((field) => !changedAt(field).includes(true))
      if (!singleUnchanged || !listsUnchanged) {
        throw new Error('path_not_found')
      }
      const rowPaths = rule.rowPerPath ? admitted.lists.get(rule.rowPerPath) : undefined
      if (!rule.rowPerPath || !rowPaths) {
        return result
      }
      const changed = changedAt(rule.rowPerPath)
      if (!changed.includes(true)) {
        return result
      }
      // The handler answered only the admitted entries, in order.
      const changedRows = changed.filter((_, index) => rowPaths[index] !== null)
      if (!Array.isArray(result) || result.length !== changedRows.length) {
        throw new Error('path_not_found')
      }
      return result.map((row, index) =>
        changedRows[index] ? { error: PROJECT_SCOPE_REFUSAL } : row
      )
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
      return repoId
        ? { ...admitted, params: { ...params, repo: `id:${repoId}`, repoHostId: 'local' } }
        : null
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
          method: sharedWorktreeRows(method, runtime, allowed),
          params: { ...params, repo: `id:${repoId}` }
        }
      }
      return { ...admitted, method: sharedWorktreeRows(method, runtime, allowed) }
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
        reads
          ? confineProjectReadPath
          : rule.kind === 'write'
            ? confineProjectWritePath
            : confineProjectLiteralPath
      )
      const extra = checkoutExclusions(
        checkout.root,
        params,
        'exclusionLists' in rule ? rule.exclusionLists : undefined
      )
      if (!paths || !extra) {
        return null
      }
      // Symlinks stay off whatever was asked or the host's setting; folder workspaces never match.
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
      const reread = reads ? rereadAfter(method, checkout, rule, params, paths) : method
      const rowPaths =
        'rowPerPath' in rule && rule.rowPerPath ? paths.lists.get(rule.rowPerPath) : null
      const runs = rowPaths ? refusedRowsRestored(reread, rowPaths) : reread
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
