import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  BuiltInWorktreeVisibilitySourceId,
  CustomWorktreeVisibilitySource,
  ExternalWorktreeVisibility,
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import {
  effectiveBuiltInWorktreeSourceVisibility,
  effectiveDefaultBuiltInWorktreeSourceVisibility,
  effectiveDefaultCustomWorktreeSourceVisibility,
  normalizeWorktreeVisibilitySourcePreferences,
  type WorktreeVisibilitySourceMatch
} from '../../../../../../shared/worktree/visibility/visibility-sources'
import {
  effectiveExternalWorktreeVisibility,
  isLegacyRepoForExternalWorktreeVisibility
} from '../../../../../../shared/worktree/visibility/external-worktree-visibility'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'

export type WorktreeVisibilitySourceRow =
  | { kind: 'built-in'; id: BuiltInWorktreeVisibilitySourceId }
  | { kind: 'custom'; source: CustomWorktreeVisibilitySource }
  | { kind: 'other' }

/** Built-ins first, then custom roots, with the catch-all last. */
export function listWorktreeVisibilitySourceRows(
  customSources: readonly CustomWorktreeVisibilitySource[]
): WorktreeVisibilitySourceRow[] {
  return [
    { kind: 'built-in', id: 'claude' },
    { kind: 'built-in', id: 'gsd' },
    ...customSources.map((source) => ({ kind: 'custom' as const, source })),
    { kind: 'other' }
  ]
}

export function getWorktreeVisibilitySourceLabel(
  source: WorktreeVisibilitySourceRow,
  t: Translate = translate
): string {
  if (source.kind === 'built-in') {
    return source.id === 'claude'
      ? t('auto.components.sidebar.WorktreeVisibilitySourceList.claude', 'Claude Code')
      : t('auto.components.sidebar.WorktreeVisibilitySourceList.gsd', 'GSD')
  }
  if (source.kind === 'other') {
    return t('auto.components.sidebar.WorktreeVisibilitySourceList.other', 'Other locations')
  }
  return (
    getRuntimePathBasename(source.source.rootPath) ||
    t('auto.components.sidebar.WorktreeVisibilitySourceList.custom', 'Custom location')
  )
}

export function getWorktreeVisibilitySourcePath(
  source: WorktreeVisibilitySourceRow,
  t: Translate = translate
): string {
  if (source.kind === 'built-in') {
    return source.id === 'claude' ? '.claude/worktrees/*' : '.gsd-workspaces/*'
  }
  if (source.kind === 'other') {
    return t(
      'auto.components.sidebar.WorktreeVisibilitySourceList.otherPath',
      'Outside listed sources'
    )
  }
  return `${source.source.rootPath.replace(/[\\/]+$/, '')}/*`
}

export function resolveWorktreeVisibilitySourceVisibility(
  repo: Repo | undefined,
  source: WorktreeVisibilitySourceRow,
  visibilityDefaults: WorktreeVisibilityDefaults,
  repoCustomSourceIds: ReadonlySet<string>
): ExternalWorktreeVisibility {
  if (source.kind === 'built-in') {
    return repo
      ? effectiveBuiltInWorktreeSourceVisibility(repo, source.id, visibilityDefaults)
      : effectiveDefaultBuiltInWorktreeSourceVisibility(visibilityDefaults, source.id)
  }
  if (source.kind === 'custom') {
    const explicit = repo
      ? normalizeWorktreeVisibilitySourcePreferences(repo.worktreeVisibilitySourcePreferences)
          ?.custom?.[source.source.id]
      : undefined
    return (
      explicit ??
      (repoCustomSourceIds.has(source.source.id)
        ? 'hide'
        : effectiveDefaultCustomWorktreeSourceVisibility(visibilityDefaults, source.source.id))
    )
  }
  return effectiveExternalWorktreeVisibility(
    repo ?? {},
    repo ? isLegacyRepoForExternalWorktreeVisibility(repo) : false,
    visibilityDefaults
  )
}

/** Same key space as worktreeVisibilitySourceRowKey, so a detected worktree finds its row. */
export function worktreeVisibilitySourceMatchKey(
  match: WorktreeVisibilitySourceMatch | null
): string {
  return match ? `${match.kind}:${match.id}` : 'other'
}

export function worktreeVisibilitySourceRowKey(source: WorktreeVisibilitySourceRow): string {
  return source.kind === 'custom'
    ? `custom:${source.source.id}`
    : source.kind === 'built-in'
      ? `built-in:${source.id}`
      : 'other'
}
