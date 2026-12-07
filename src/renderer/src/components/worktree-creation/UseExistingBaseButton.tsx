import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'

/** Lets a create stuck on a slow base fetch start from the tracking ref already on this computer. */
export function UseExistingBaseButton({
  entry
}: {
  entry: Pick<PendingWorktreeCreation, 'creationId' | 'status' | 'phase' | 'existingBase'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const existingBase =
    entry.status === 'creating' && entry.phase === 'fetching' ? entry.existingBase : undefined
  const createFromExistingBase = existingBase
    ? window.api.worktrees.createFromExistingBase
    : undefined
  if (!existingBase || !createFromExistingBase) {
    return null
  }
  return (
    <button
      type="button"
      title={t(
        'auto.components.worktree.creation.UseExistingBaseButton.title',
        'Stop waiting for the fetch and start from the {{base}} already on this computer. It may be missing recent remote changes.',
        { base: existingBase }
      )}
      onClick={() => void createFromExistingBase({ creationId: entry.creationId })}
      className="text-foreground hover:underline"
    >
      {t('auto.components.worktree.creation.UseExistingBaseButton.label', 'Use local {{base}}', {
        base: existingBase
      })}
    </button>
  )
}
