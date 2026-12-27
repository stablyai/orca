import React from 'react'
import { Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'

/** Unsaved texts an older move left on this computer; nothing opens until the user asks. */
export function WslMoveKeptEditsCard({
  edits,
  perOpen,
  opening,
  onOpen,
  onLater,
  onHide
}: {
  edits: readonly WslMoveKeptEdit[]
  perOpen: number
  opening: boolean
  onOpen: () => void
  onLater: () => void
  onHide: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const projects = [...new Set(edits.map(({ projectName }) => projectName).filter(Boolean))]
  return (
    <section
      aria-label={t('wslMove.keptEdits.label', 'Unsaved edits from before a move to WSL')}
      data-testid="wsl-move-kept-edits"
      className="mx-2 mb-2 shrink-0 rounded-md border border-border bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground"
    >
      <div className="flex items-start gap-2">
        <Info className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-xs font-semibold leading-snug">
            {t('wslMove.keptEdits.title', 'Found {{count}} unsaved edits', {
              count: edits.length,
              defaultValue_one: 'Found {{count}} unsaved edit'
            })}
          </p>
          <p className="text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">
            {projects.length > 0
              ? t(
                  'wslMove.keptEdits.fromProjects',
                  'From before the move to WSL: {{projects}}. Open adds each as a new file in its own workspace, or in the current one if that isn’t available, named after the original. Your saved files don’t change.',
                  { projects: projects.join(', ') }
                )
              : t(
                  'wslMove.keptEdits.fromMove',
                  'From before the move to WSL. Open adds each as a new file in its own workspace, or in the current one if that isn’t available, named after the original. Your saved files don’t change.'
                )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" size="xs" onClick={onOpen} disabled={opening}>
              {edits.length > perOpen
                ? t('wslMove.keptEdits.openSome', 'Open {{n}}', { n: perOpen })
                : t('wslMove.keptEdits.open', 'Open')}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={onLater} disabled={opening}>
              {t('wslMove.keptEdits.later', 'Later')}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={onHide} disabled={opening}>
              {t('wslMove.keptEdits.hide', 'Don’t show again')}
            </Button>
          </div>
        </div>
      </div>
    </section>
  )
}
