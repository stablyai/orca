import type { Translate } from '@/i18n/use-translate'
import type { WorktreeGitIdentityDisplay } from '../../../../shared/worktree/row-display/git-identity-display'

export type DetachedHeadDisplay = Extract<WorktreeGitIdentityDisplay, { kind: 'detached' }>

/** The shared display spells these in English for every consumer; the UI shows them translated. */
export function detachedHeadLabels(
  display: DetachedHeadDisplay,
  t: Translate
): Pick<DetachedHeadDisplay, 'sidebarLabel' | 'sourceControlLabel' | 'tooltip'> {
  const head = display.shortHead
  return {
    sidebarLabel: t('sourceControl.detachedHead.sidebarLabel', 'Detached HEAD @ {{head}}', {
      head
    }),
    sourceControlLabel: t('sourceControl.detachedHead.label', 'Detached HEAD · {{head}}', {
      head
    }),
    tooltip: t(
      'sourceControl.detachedHead.tooltip',
      'Detached HEAD at {{head}}. You are viewing a commit, not a branch.',
      { head }
    )
  }
}
