import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  ExternalWorktreeVisibility,
  Repo,
  WorktreeVisibilityDefaults
} from '../../../../../../shared/repository/repo-types'
import { effectiveExternalWorktreeVisibility } from '../../../../../../shared/worktree/visibility/external-worktree-visibility'
import {
  effectiveDefaultBuiltInWorktreeSourceVisibility,
  effectiveDefaultCustomWorktreeSourceVisibility,
  normalizeWorktreeVisibilitySourcePreferences
} from '../../../../../../shared/worktree/visibility/visibility-sources'
import type { WorktreeVisibilitySourceRow } from './worktree-visibility-source-rows'

export type WorktreeVisibilitySourceProvenance = {
  kind: 'global' | 'project-override' | 'project-source'
  globalVisibility: ExternalWorktreeVisibility
}

/** What this source resolves to for a project that has no opinion of its own. */
export function globalWorktreeVisibilitySourceValue(
  source: WorktreeVisibilitySourceRow,
  visibilityDefaults: WorktreeVisibilityDefaults | undefined
): ExternalWorktreeVisibility {
  if (source.kind === 'built-in') {
    return effectiveDefaultBuiltInWorktreeSourceVisibility(visibilityDefaults, source.id)
  }
  if (source.kind === 'custom') {
    return effectiveDefaultCustomWorktreeSourceVisibility(visibilityDefaults, source.source.id)
  }
  return effectiveExternalWorktreeVisibility({}, false, visibilityDefaults)
}

export function getWorktreeVisibilitySourceProvenance(
  repo: Repo | undefined,
  source: WorktreeVisibilitySourceRow,
  visibilityDefaults: WorktreeVisibilityDefaults,
  repoCustomSourceIds: ReadonlySet<string>
): WorktreeVisibilitySourceProvenance | null {
  if (!repo) {
    return null
  }
  const globalVisibility = globalWorktreeVisibilitySourceValue(source, visibilityDefaults)
  if (source.kind === 'custom' && repoCustomSourceIds.has(source.source.id)) {
    return { kind: 'project-source', globalVisibility }
  }
  const preferences = normalizeWorktreeVisibilitySourcePreferences(
    repo.worktreeVisibilitySourcePreferences
  )
  const overridden =
    source.kind === 'built-in'
      ? preferences?.builtIn?.[source.id] !== undefined ||
        repo.agentWorktreeVisibility !== undefined
      : source.kind === 'custom'
        ? preferences?.custom?.[source.source.id] !== undefined
        : repo.externalWorktreeVisibility !== undefined
  return { kind: overridden ? 'project-override' : 'global', globalVisibility }
}

export function worktreeVisibilityValueLabel(
  visibility: ExternalWorktreeVisibility,
  t: Translate = translate
): string {
  return visibility === 'show'
    ? t('auto.components.sidebar.WorktreeVisibilitySourceList.show', 'Show')
    : t('auto.components.sidebar.WorktreeVisibilitySourceList.hide', 'Hide')
}

/** Show an override notice only when the project disagrees with the global value. */
export function getWorktreeVisibilityOverrideNotice(
  provenance: WorktreeVisibilitySourceProvenance | null,
  visibility: ExternalWorktreeVisibility,
  t: Translate = translate
): string | null {
  if (provenance?.kind !== 'project-override' || provenance.globalVisibility === visibility) {
    return null
  }
  return t(
    'auto.components.sidebar.WorktreeVisibilitySourceList.overridingGlobal',
    'Overriding global setting: {{value0}}',
    { value0: worktreeVisibilityValueLabel(provenance.globalVisibility, t) }
  )
}
