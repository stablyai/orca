import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { describeClipboardWriteFailure } from '@/lib/clipboard/clipboard-write-failure'
import type {
  DistroWorktreeMoveNotice,
  FinishedDistroWorktreeMoveNotice
} from '#shared/wsl-move/distro-worktree-move-types'
import { isEnvFile, WslDriveOldFolderFiles } from './WslDriveOldFolderFiles'
import { leftWorktreeLines } from './wsl-drive-worktree-move-copy'

/** What a move left behind, until it is dismissed. */
export function WslDriveWorktreeMoveNotices({
  projectId,
  runsWindowsGit
}: {
  projectId: string
  runsWindowsGit: boolean
}): React.JSX.Element | null {
  const [notices, setNotices] = useState<DistroWorktreeMoveNotice[]>([])
  useEffect(() => {
    let isCurrent = true
    window.api.wslDriveProject.worktreeMoveNotices(projectId).then(
      (found) => {
        if (isCurrent) {
          setNotices(found)
        }
      },
      () => undefined
    )
    return () => {
      isCurrent = false
    }
  }, [projectId])
  const dismiss = (migrationId: string): void => {
    setNotices((shown) => shown.filter((notice) => notice.migrationId !== migrationId))
    void window.api.wslDriveProject.dismissWorktreeMoveNotice(migrationId).catch(() => undefined)
  }
  return notices.length > 0 ? (
    <>
      {notices.map((notice) => (
        <WslDriveWorktreeMoveNoticeView
          key={notice.migrationId}
          notice={notice}
          runsWindowsGit={runsWindowsGit}
          onDismiss={() => dismiss(notice.migrationId)}
        />
      ))}
    </>
  ) : null
}

export function WslDriveWorktreeMoveNoticeView({
  notice,
  runsWindowsGit,
  onDismiss
}: {
  notice: DistroWorktreeMoveNotice
  runsWindowsGit: boolean
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="space-y-2 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground wrap-anywhere"
    >
      {notice.kind === 'moved' ? (
        <FinishedMove notice={notice} />
      ) : (
        notice.worktrees.map((worktree) => (
          <div key={worktree.path} className="space-y-1">
            {leftWorktreeLines(worktree, runsWindowsGit, t).map((line, index) => (
              <p key={line} className={index === 0 ? 'text-foreground' : undefined}>
                {line}
              </p>
            ))}
          </div>
        ))
      )}
      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={onDismiss}>
          {t('wslDriveWorktreeMove.notice.dismiss', 'Dismiss')}
        </Button>
      </div>
    </div>
  )
}

/** Where the workspaces are now, and what only the old folders have. */
function FinishedMove({ notice }: { notice: FinishedDistroWorktreeMoveNotice }): React.JSX.Element {
  const t = useTranslate()
  const { distro, worktrees, lineEndingsNotSet, lineEndingsNotSetIn = [] } = notice
  const hasFiles = worktrees.some(({ onlyInOldFolder }) => onlyInOldFolder.total > 0)
  const hasEnvFile = worktrees.some(({ onlyInOldFolder }) => onlyInOldFolder.names.some(isEnvFile))
  const copyPath = async (path: string): Promise<void> => {
    try {
      await window.api.ui.writeClipboardText(path)
      toast.success(t('wslDriveWorktreeMove.notice.copied', 'Path copied'))
    } catch (error) {
      toast.error(t('wslDriveWorktreeMove.notice.copyFailed', 'Could not copy the path'), {
        description: describeClipboardWriteFailure(error)
      })
    }
  }
  return (
    <>
      <p className="text-foreground">
        {t(
          'wslDriveWorktreeMove.notice.moved',
          '{{count}} workspaces are now on your Windows drive, and this project uses Git for Windows.',
          {
            count: worktrees.length,
            defaultValue_one:
              'One workspace is now on your Windows drive, and this project uses Git for Windows.'
          }
        )}
      </p>
      <p>
        {t(
          'wslDriveWorktreeMove.notice.oldFolders',
          'The old folders are still in {{distro}}. The branches are now checked out in the new folders only.',
          { distro }
        )}
      </p>
      {lineEndingsNotSet ? (
        <p>
          {t(
            'wslDriveWorktreeMove.notice.lineEndingsNotSet',
            'Orca could not set core.autocrlf in this project’s repository, so Git in WSL terminals may show every file as changed. To fix it, run git config core.autocrlf true there.'
          )}
        </p>
      ) : null}
      {lineEndingsNotSetIn.length > 0 ? (
        <ul>
          {lineEndingsNotSetIn.map((path) => (
            <li key={path} className="break-all text-foreground">
              {path}
            </li>
          ))}
        </ul>
      ) : null}
      {hasFiles ? (
        <p>
          {hasEnvFile
            ? t(
                'wslDriveWorktreeMove.notice.ignoredFilesEnv',
                'Some ignored files exist only in the old folders. Copy the ones you need, such as .env.'
              )
            : t(
                'wslDriveWorktreeMove.notice.ignoredFiles',
                'Some ignored files exist only in the old folders. Copy the ones you need.'
              )}
        </p>
      ) : null}
      <ul className="space-y-2">
        {worktrees.map(({ path, targetPath, onlyInOldFolder }) => (
          <li key={path} className="space-y-0.5">
            <p>
              {path} → <span className="text-foreground">{targetPath}</span>
            </p>
            {onlyInOldFolder.total > 0 ? (
              <p>
                {t('wslDriveWorktreeMove.notice.onlyThere', 'Only in the old folder:')}{' '}
                <WslDriveOldFolderFiles files={onlyInOldFolder} />
              </p>
            ) : null}
            <Button type="button" variant="outline" size="xs" onClick={() => void copyPath(path)}>
              {t('wslDriveWorktreeMove.notice.copyOldPath', 'Copy old path')}
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}
