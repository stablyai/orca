import React from 'react'
import { Button } from '@/components/ui/button'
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
    <p className="flex min-w-0 flex-wrap items-center gap-x-1 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="link-quiet"
        size="inlineText"
        className="max-w-full break-all whitespace-normal"
        onClick={() => {
          void createFromExistingBase({ creationId: entry.creationId }).catch(() => {})
        }}
      >
        {t('auto.components.worktree.creation.UseExistingBaseButton.label', 'Use local {{base}}', {
          base: existingBase
        })}
      </Button>
      <span>
        {t(
          'auto.components.worktree.creation.UseExistingBaseButton.caveat',
          'It may be missing recent remote changes.'
        )}
      </span>
    </p>
  )
}
