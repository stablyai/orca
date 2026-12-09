import React from 'react'
import { FolderInput } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { openWslMoveDialogFor, useWslMoveCandidateCount } from './wsl-move-entry'

/**
 * A visible Move on a WSL host row while projects still open the distro's files from Windows.
 * Reads only the renderer catalog; the dialog it opens is the user's action.
 */
export function WslMoveHostRowOffer({ distro }: { distro: string }): React.JSX.Element | null {
  const t = useTranslate()
  const count = useWslMoveCandidateCount(distro)
  if (count === 0) {
    return null
  }
  return (
    <div className="flex items-center gap-2 text-xs" data-testid="wsl-move-host-offer">
      <FolderInput className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-muted-foreground">
        {t(
          'wslMove.entry.hostRowOffer',
          "{{count}} projects open this distro's files from Windows.",
          { count, defaultValue_one: "{{count}} project opens this distro's files from Windows." }
        )}
      </span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={() => openWslMoveDialogFor(distro)}
      >
        {t('wslMove.entry.hostRowOfferButton', 'Move {{count}} projects…', {
          count,
          defaultValue_one: 'Move {{count}} project…'
        })}
      </Button>
    </div>
  )
}
