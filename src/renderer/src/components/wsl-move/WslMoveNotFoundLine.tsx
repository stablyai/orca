import React from 'react'
import { CircleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { WslMoveNotFoundProject } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

// The line stays one line's worth; the rest are counted in the number.
const NAMES_SHOWN = 5

async function removeNotFound(distro: string): Promise<void> {
  await window.api.wslMove.orchestratorUserAction({ distro, action: 'remove-not-found' })
  await useAppStore.getState().fetchWslMovedProjects()
}

/** R38: the moved projects the user's Move found neither on the new distro's host nor as folders. */
export function WslMoveNotFoundLine({
  distro,
  projects
}: {
  distro: string
  projects: readonly WslMoveNotFoundProject[]
}): React.JSX.Element {
  const t = useTranslate()
  const shown = projects.slice(0, NAMES_SHOWN).map(({ name }) => name)
  const names = projects.length > NAMES_SHOWN ? `${shown.join(', ')}, …` : shown.join(', ')
  const text =
    projects.length === 1
      ? t(
          'wslMove.orchestrator.notFoundOne',
          "1 project wasn't found in the new {{distro}}: {{names}}",
          {
            distro,
            names
          }
        )
      : t(
          'wslMove.orchestrator.notFoundMany',
          "{{n}} projects weren't found in the new {{distro}}: {{names}}",
          { n: projects.length, distro, names }
        )
  return (
    <div className="flex gap-2 text-xs" data-testid="wsl-move-not-found">
      <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-muted-foreground">{text}</div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void removeNotFound(distro).catch(console.error)}
        >
          {t('wslMove.orchestrator.removeNotFound', 'Remove from Orca')}
        </Button>
      </div>
    </div>
  )
}
