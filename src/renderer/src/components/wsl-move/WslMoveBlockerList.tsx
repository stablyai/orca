import React from 'react'
import { CircleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type {
  WslMoveBlocker,
  WslMoveRowRef
} from '../../../../shared/wsl-move/wsl-move-driver-types'
import { wslMoveBlockerHint, wslMoveBlockerTitle } from './wsl-move-blocker-copy'

/** One blocker kind, with the projects it names that the user can leave out of the move. */
export type WslMoveBlockerView = {
  blocker: WslMoveBlocker
  /** The projects holding it, when known; "Skip" is offered only where main allows it. */
  projects: (WslMoveRowRef & { name: string })[]
}

export function WslMoveBlockerList({
  blockers,
  leftAsleep,
  onSkip
}: {
  blockers: WslMoveBlockerView[]
  leftAsleep?: boolean
  onSkip?: (refs: WslMoveRowRef[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-2" data-testid="wsl-move-blockers">
      <div className="text-xs font-medium text-muted-foreground">
        {t('wslMove.blockers.title', 'Before these projects can move')}
      </div>
      <ul className="space-y-2">
        {blockers.map(({ blocker, projects }) => {
          const canSkip = onSkip && blocker.actions.includes('skip-project') && projects.length > 0
          return (
            <li
              key={`${blocker.kind}:${blocker.chats ? 'chats' : ''}`}
              className="flex gap-2.5 rounded-md border border-border px-3 py-2"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-medium">{wslMoveBlockerTitle(blocker, t)}</div>
                {projects.length > 0 ? (
                  <div className="text-xs text-muted-foreground">
                    {t('wslMove.blockers.inProjects', 'In {{names}}', {
                      names: projects.map((project) => project.name).join(', ')
                    })}
                  </div>
                ) : null}
                <div className="text-xs text-muted-foreground">
                  {wslMoveBlockerHint(blocker, t, leftAsleep)}
                </div>
                {canSkip ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onSkip(projects)}
                  >
                    {projects.length === 1
                      ? t('wslMove.blockers.skipOne', 'Skip {{name}}', {
                          name: projects[0].name
                        })
                      : t('wslMove.blockers.skipMany', 'Skip {{n}} projects', {
                          n: projects.length
                        })}
                  </Button>
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
