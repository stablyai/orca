import React from 'react'
import { CircleAlert } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import {
  WSL_MOVE_UNREAD_CHATS_ID,
  type WslMoveBlocker,
  type WslMoveRowRef
} from '#shared/wsl-move/wsl-move-driver-types'
import { closeWslMoveDialog } from './wsl-move-dialog-close'
import {
  showBlockingChat,
  showBlockingTerminal
} from '../move-status/WslMoveOrchestratorStatusLine'
import { wslMoveBlockerHint, wslMoveBlockerTitle } from './wsl-move-blocker-copy'
import { wslMoveBlockingPane } from './wsl-move-blocking-pane'

/** One blocker kind, with the projects it names that the user can leave out of the move. */
export type WslMoveBlockerView = {
  blocker: WslMoveBlocker
  /** The projects holding it, when known; "Skip" is offered only where main allows it. */
  projects: (WslMoveRowRef & { name: string })[]
}

/** The terminal or chat the user can go to and end; null where there is none to show. */
function blockingWork(
  blocker: WslMoveBlocker
): { shows: 'terminal' | 'chat'; show: () => void } | null {
  const pane = wslMoveBlockingPane(blocker)
  if (pane) {
    return { shows: 'terminal', show: () => showBlockingTerminal(pane) }
  }
  const chat = blocker.chats?.find(({ sessionId }) => sessionId !== WSL_MOVE_UNREAD_CHATS_ID)
  return chat ? { shows: 'chat', show: () => showBlockingChat(chat) } : null
}

export function WslMoveBlockerList({
  blockers,
  usableUntilRestart,
  onSkip
}: {
  blockers: WslMoveBlockerView[]
  usableUntilRestart?: boolean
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
          const work = blockingWork(blocker)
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
                  {wslMoveBlockerHint(blocker, t)}
                </div>
                {canSkip || work ? (
                  <div className="flex flex-wrap gap-1.5">
                    {work ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => {
                          closeWslMoveDialog()
                          work.show()
                        }}
                      >
                        {work.shows === 'chat'
                          ? t('wslMove.orchestrator.showChat', 'Show chat')
                          : t('wslMove.orchestrator.showTerminal', 'Show terminal')}
                      </Button>
                    ) : null}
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
                ) : null}
              </div>
            </li>
          )
        })}
      </ul>
      {usableUntilRestart ? (
        <p className="text-xs text-muted-foreground" data-testid="wsl-move-usable-until-restart">
          {t(
            'wslMove.blockers.usableUntilRestart',
            'You can use these projects until Orca restarts. Once this work has ended, choose Move again.'
          )}
        </p>
      ) : null}
    </div>
  )
}
