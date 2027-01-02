import { useTranslate } from '@/i18n/use-translate'

/** What a whole-workspace move carries and what happens here, before the person confirms. */
export function WorkspaceMoveSummary({
  isFolder,
  chats,
  busy
}: {
  isFolder: boolean
  chats: number
  busy: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-3 text-sm">
      <section className="flex flex-col gap-1">
        <h3 className="font-medium">{t('components.sidebar.hostMove.moves', 'Moves')}</h3>
        <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
          <li>
            {isFolder
              ? t(
                  'components.sidebar.hostMove.movesFolder',
                  'The folder’s files, except ignored and secret-looking ones, into the same project group there'
                )
              : t(
                  'components.sidebar.hostMove.movesWorktree',
                  'The branch, its commits and uncommitted files, rebuilt in a new worktree there'
                )}
          </li>
          {chats > 0 ? (
            <li>
              {t(
                'components.sidebar.hostMove.movesChats',
                '{{count}} Claude or Codex chats with their full history, resumed there',
                { count: chats }
              )}
            </li>
          ) : null}
          {busy ? (
            <li>
              {t(
                'components.sidebar.hostMove.movesBusy',
                'The agent is in a turn: it stops now and resumes there from where it stopped'
              )}
            </li>
          ) : null}
          <li>
            {t(
              'components.sidebar.hostMove.movesTerminals',
              'Its terminals close here and open fresh there'
            )}
          </li>
        </ul>
      </section>
      <section className="flex flex-col gap-1">
        <h3 className="font-medium">{t('components.sidebar.hostMove.afterwards', 'Afterwards')}</h3>
        <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
          <li>
            {isFolder
              ? t(
                  'components.sidebar.hostMove.removedFolder',
                  'This workspace is removed here once it opens there; its folder stays on disk'
                )
              : t(
                  'components.sidebar.hostMove.removedWorktree',
                  'This workspace is removed here once it opens there; its branch stays'
                )}
          </li>
          <li>
            {t(
              'components.sidebar.hostMove.keptOnFailure',
              'If the move or a chat fails, the workspace stays here as it is'
            )}
          </li>
        </ul>
      </section>
    </div>
  )
}
