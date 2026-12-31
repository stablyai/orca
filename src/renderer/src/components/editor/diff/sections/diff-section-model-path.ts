import type { DiffSection } from './diff-section-types'

/** Monaco reuses a live model by path. Working-tree rows share one so unsaved edits stay in step. */
export function diffSectionModelPathBase(
  section: Pick<DiffSection, 'area' | 'key'>,
  worktreeId: string | null | undefined,
  draftScope: string,
  contentGeneration = 0
): string {
  const modelScope = section.area ? '' : draftScope
  return `diff-section:${encodeURIComponent(worktreeId ?? 'review')}:${encodeURIComponent(modelScope)}:${encodeURIComponent(section.key)}:${contentGeneration}`
}
