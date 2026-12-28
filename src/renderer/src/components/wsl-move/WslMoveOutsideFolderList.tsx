import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/store'
import type { WslMoveOutsideFolders } from '../../../../shared/wsl-move/wsl-move-repo-folders'
import { closeWslMoveDialog } from './wsl-move-dialog-close'

const FOLDERS_NAMED = 3

function openRepoSettings(repoId: string): void {
  closeWslMoveDialog()
  const state = useAppStore.getState()
  state.openSettingsTarget({ pane: 'repo', repoId })
  state.openSettingsPage()
}

/** Names the folders that keep a project here, and the way to the setting behind one of them. */
export function WslMoveOutsideFolderList({
  outside,
  distro
}: {
  outside: WslMoveOutsideFolders & { repoId: string }
  distro: string
}): React.JSX.Element {
  const t = useTranslate()
  const { worktreeLocation, folders, repoId } = outside
  const named = folders.slice(0, FOLDERS_NAMED - (worktreeLocation ? 1 : 0))
  const more = folders.length - named.length
  return (
    <>
      <ul className="list-disc space-y-0.5 pl-5 wrap-anywhere">
        {worktreeLocation ? (
          <li>
            {t('wslMove.outside.worktreeLocation', '{{folder}} (its Worktree location setting)', {
              folder: worktreeLocation
            })}
          </li>
        ) : null}
        {named.map((folder) => (
          <li key={folder}>{folder}</li>
        ))}
        {more > 0 ? (
          <li>{t('wslMove.outside.more', 'and {{count}} more', { count: more })}</li>
        ) : null}
      </ul>
      {worktreeLocation && folders.length > 0 ? (
        <p className="mt-1">
          {t(
            'wslMove.outside.changeSettingToo',
            'Changing Worktree location isn’t enough on its own: its other folders above are outside {{distro}} too.',
            { distro }
          )}
        </p>
      ) : null}
      {worktreeLocation && folders.length === 0 ? (
        <div className="mt-1 space-y-1.5">
          <p>
            {t(
              'wslMove.outside.changeSetting',
              'Change Worktree location in the project’s settings to a folder inside {{distro}}, or clear it. Then check again.',
              { distro }
            )}
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => openRepoSettings(repoId)}
          >
            {t('wslMove.outside.openSettings', 'Open project settings')}
          </Button>
        </div>
      ) : null}
    </>
  )
}
