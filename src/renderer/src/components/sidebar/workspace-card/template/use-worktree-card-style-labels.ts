import { useTranslate } from '@/i18n/use-translate'
import type { WorktreeCardStyle } from '@/store/appearance/worktree-card-style'

export function useWorktreeCardStyleLabels(): Record<WorktreeCardStyle, string> {
  const t = useTranslate()
  return {
    classic: t('auto.components.settings.ExperimentalPane.worktreeCardStyle.classic', 'Classic'),
    v1: t('settings.appearance.worktreeCardStyle.prFocused', 'PR focused'),
    v2: t('settings.appearance.worktreeCardStyle.minimal', 'Minimal'),
    tree: t('settings.appearance.worktreeCardStyle.compactTree', 'Compact tree')
  }
}
