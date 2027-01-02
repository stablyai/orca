import { readLinkedTaskIssuesWithLimit } from '../../linked-issues/read-linked-task-issues'
import type {
  LinearIssueRead,
  LinearIssueLease,
  LinearIssueView
} from '@/store/slices/linear/linear-issue-read-lifecycle'
import type { LinearIssue } from '#shared/linear/issue-types'
import type { LinearWorkspace } from '#shared/linear/workspace-types'
import type { Worktree } from '#shared/worktree/types'
import {
  getLinearOrganizationUrlKeyFromIssueUrl,
  isLinearIssueUrlResolutionMatch,
  parseLinearIssueInput,
  parseLinearIssueUrlIntent
} from '#shared/linear/links'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import { normalizeLinearIdentifier } from '../../../../lib/work-items/linear/linear-issue-workspace-attachment'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { linearIssueKey } from './task-page-linear-cache-selectors'

type LinkedLinearIssueRef = {
  identifier: string
  workspaceId: string | null
  organizationUrlKey?: string
  sourceContext?: TaskSourceContext | null
}

type LinkedLinearWorktreeFields = Pick<Worktree, 'linkedLinearIssue'> &
  Partial<
    Pick<
      Worktree,
      | 'isArchived'
      | 'linkedLinearIssueWorkspaceId'
      | 'linkedLinearIssueOrganizationUrlKey'
      | 'linkedTaskSourceContext'
      | 'linkedItems'
    >
  >

function linkedLinearRefScope(ref: LinkedLinearIssueRef): string {
  const sourceScope = ref.sourceContext ? getTaskSourceCacheScope(ref.sourceContext) : ''
  return `${ref.workspaceId ?? ''}::${ref.organizationUrlKey?.toLowerCase() ?? ''}::${sourceScope}`
}

// Why: Has Workspace is an Orca workspace view, not a Linear API filter.
export function collectLinkedLinearIssueRefsFromWorktrees(
  worktrees: readonly LinkedLinearWorktreeFields[],
  options?: {
    workspaceId?: string | null
    workspaces?: readonly Pick<LinearWorkspace, 'id' | 'organizationUrlKey'>[]
  }
): LinkedLinearIssueRef[] {
  const selectedWorkspaceId =
    options?.workspaceId && options.workspaceId !== 'all' ? options.workspaceId : null
  const workspaceIdByOrgKey = new Map<string, string>()
  for (const workspace of options?.workspaces ?? []) {
    if (workspace.organizationUrlKey) {
      workspaceIdByOrgKey.set(workspace.organizationUrlKey.toLowerCase(), workspace.id)
    }
  }
  const byIdentifier = new Map<string, LinkedLinearIssueRef[]>()

  function addRef(
    identifier: string,
    linkedWorkspaceId: string | null | undefined,
    organizationUrlKey: string | null | undefined,
    sourceContext: TaskSourceContext | null | undefined
  ): void {
    const sourceWorkspaceId =
      sourceContext?.providerIdentity?.provider === 'linear'
        ? sourceContext.providerIdentity.workspaceId
        : null
    const workspaceId =
      linkedWorkspaceId?.trim() ||
      sourceWorkspaceId?.trim() ||
      (organizationUrlKey
        ? (workspaceIdByOrgKey.get(organizationUrlKey.toLowerCase()) ?? null)
        : null)
    if (selectedWorkspaceId && workspaceId && workspaceId !== selectedWorkspaceId) {
      return
    }
    const ref: LinkedLinearIssueRef = {
      identifier,
      workspaceId,
      ...(organizationUrlKey ? { organizationUrlKey } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {})
    }
    const sourceScope = sourceContext ? getTaskSourceCacheScope(sourceContext) : ''
    const refScope = linkedLinearRefScope(ref)
    const existing = byIdentifier.get(identifier)
    if (!existing) {
      byIdentifier.set(identifier, [ref])
      return
    }
    if (existing.some((candidate) => linkedLinearRefScope(candidate) === refScope)) {
      return
    }
    const unscopedIndex = existing.findIndex(
      (candidate) =>
        !candidate.workspaceId &&
        !candidate.organizationUrlKey &&
        (candidate.sourceContext ? getTaskSourceCacheScope(candidate.sourceContext) : '') ===
          sourceScope
    )
    if ((workspaceId || organizationUrlKey) && unscopedIndex !== -1) {
      existing[unscopedIndex] = ref
    } else if (!workspaceId && !organizationUrlKey) {
      const hasSameSourceScope = existing.some(
        (candidate) =>
          (candidate.sourceContext ? getTaskSourceCacheScope(candidate.sourceContext) : '') ===
          sourceScope
      )
      if (!hasSameSourceScope) {
        existing.push(ref)
      }
    } else {
      existing.push(ref)
    }
  }

  for (const worktree of worktrees) {
    if (worktree.isArchived) {
      continue
    }
    const legacyIdentifier = normalizeLinearIdentifier(worktree.linkedLinearIssue)
    if (legacyIdentifier) {
      addRef(
        legacyIdentifier,
        worktree.linkedLinearIssueWorkspaceId,
        worktree.linkedLinearIssueOrganizationUrlKey?.trim() ||
          parseLinearIssueInput(worktree.linkedLinearIssue ?? '')?.organizationUrlKey,
        worktree.linkedTaskSourceContext
      )
    }
    for (const item of worktree.linkedItems ?? []) {
      if (item.provider !== 'linear') {
        continue
      }
      const identifier = normalizeLinearIdentifier(item.identifier ?? item.linearIdentifier)
      if (!identifier || identifier === legacyIdentifier) {
        continue
      }
      addRef(
        identifier,
        item.linearWorkspaceId,
        item.linearOrganizationUrlKey ?? getLinearOrganizationUrlKeyFromIssueUrl(item.url),
        item.taskSourceContext
      )
    }
  }

  return [...byIdentifier.values()].flat()
}

export function filterLinearIssuesForInOrcaWorkspace(
  issues: readonly LinearIssue[],
  workspaceId: string | null | undefined
): LinearIssue[] {
  // Why: one ticket can be linked from several workspaces under different source scopes; show it once.
  const seen = new Set<string>()
  return issues.filter((issue) => {
    if (
      workspaceId &&
      workspaceId !== 'all' &&
      issue.workspaceId &&
      issue.workspaceId !== workspaceId
    ) {
      return false
    }
    const key = linearIssueKey(issue)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

const SEARCH_WORD_SEPARATOR = /\s+/

export function filterLinearIssuesBySearchQuery(
  issues: readonly LinearIssue[],
  query: string
): LinearIssue[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return [...issues]
  }
  const words = [...new Set(foldSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))]
    .filter(Boolean)
    .map(toComposedSearchQuery)
  if (words.length === 0) {
    return [...issues]
  }
  const intent = parseLinearIssueUrlIntent(trimmed)
  return issues.filter((issue) => {
    if (intent && isLinearIssueUrlResolutionMatch(intent, issue)) {
      return true
    }
    const fields = [issue.identifier, issue.title, issue.team.name, issue.assignee?.displayName]
      .filter((value): value is string => Boolean(value))
      .map((value) => foldSearchText(value))
    return words.every((word) => fields.some((field) => includesComposedSearchText(field, word)))
  })
}

export function linkedLinearIssueRefsSignature(refs: readonly LinkedLinearIssueRef[]): string {
  return refs
    .map((ref) => `${ref.identifier.toUpperCase()}::${linkedLinearRefScope(ref)}`)
    .sort()
    .join('|')
}

export function readLinkedLinearIssuesWithLimit(
  refs: readonly LinkedLinearIssueRef[],
  read: (ref: LinkedLinearIssueRef) => LinearIssueRead<LinearIssue | null>,
  concurrency = 6
): LinearIssueRead<(LinearIssue | null)[]> {
  return {
    acquire: (isLive = () => true) => {
      let live = true
      let initializing = true
      const children = new Map<
        LinkedLinearIssueRef,
        {
          lease: LinearIssueLease<LinearIssue | null>
          view: LinearIssueView<LinearIssue | null>
          release: () => void
        }
      >()
      const listeners = new Set<() => void>()
      let view: LinearIssueView<(LinearIssue | null)[]> = { kind: 'loading', data: null }
      const notify = () => {
        // oxlint-disable-next-line unicorn/no-useless-spread -- Why: subscribers may change the listener set synchronously.
        for (const listener of [...listeners]) {
          listener()
        }
      }
      const update = () => {
        if (!live || initializing) {
          return
        }
        const ordered = refs.map((ref) => children.get(ref))
        if (ordered.some((child) => child?.view.kind === 'abandoned')) {
          view = { kind: 'abandoned', data: null }
          notify()
          return
        }
        const loading = ordered.some((child) => child?.view.kind === 'loading')
        const data = ordered.map((child) =>
          child?.view.kind === 'data' || child?.view.kind === 'loading' ? child.view.data : null
        )
        view = loading ? { kind: 'loading', data } : { kind: 'data', data }
        notify()
      }
      void readLinkedTaskIssuesWithLimit(
        refs,
        async (ref) => {
          if (!live || !isLive() || view.kind === 'abandoned') {
            return null
          }
          const lease = read(ref).acquire(() => live && isLive())
          const child = { lease, view: lease.currentView(), release: () => {} }
          children.set(ref, child)
          child.release = lease.subscribe(() => {
            child.view = lease.currentView()
            update()
          })
          await lease.waitForCurrentTerminal()
          return null
        },
        concurrency
      ).then(() => {
        initializing = false
        update()
      })
      return {
        currentView: () => (live && isLive() ? view : { kind: 'abandoned', data: null }),
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        commit: (expected, previous, reduce) => {
          if (
            !live ||
            !isLive() ||
            expected !== view ||
            [...children.values()].some(
              (child) => !child.lease.commit(child.view, false, () => true)
            )
          ) {
            return previous
          }
          return reduce(previous, expected.data)
        },
        waitForCurrentTerminal: () =>
          new Promise((resolve) => {
            const finish = () => {
              if (!live || view.kind !== 'loading') {
                listeners.delete(finish)
                resolve(live ? view : { kind: 'abandoned', data: null })
              }
            }
            listeners.add(finish)
            finish()
          }),
        release: () => {
          live = false
          notify()
          listeners.clear()
          for (const child of children.values()) {
            child.release()
            child.lease.release()
          }
        }
      }
    }
  }
}
