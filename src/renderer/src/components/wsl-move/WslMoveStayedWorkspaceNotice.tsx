import React from 'react'
import { Info, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { WslMoveStayedWorkspace } from '../../../../shared/wsl-move/wsl-move-stayed-workspace'
import { closeStayedWorkspaceNotice, useStayedWorkspace } from './wsl-move-stayed-workspace-store'

/** What stayed on this computer when the workspace's project moved, one sentence per thing. */
export function WslMoveStayedWorkspaceText({
  workspace
}: {
  workspace: WslMoveStayedWorkspace
}): React.JSX.Element {
  const t = useTranslate()
  const { distro, tabsKept, textKept, textOpensAtNextStart, outputKept, chatsKept } = workspace
  const lines = [
    tabsKept === 'folder-missing' && textKept
      ? t(
          'wslMove.stayedWorkspace.folderMissingWithText',
          'Some tabs and unsaved edits are kept on this computer. They come back when this folder is available.'
        )
      : null,
    tabsKept === 'folder-missing' && !textKept
      ? t(
          'wslMove.stayedWorkspace.folderMissing',
          'Some tabs are kept on this computer. They come back when this folder is available.'
        )
      : null,
    tabsKept === 'host-outdated'
      ? t(
          'wslMove.stayedWorkspace.hostOutdated',
          'Some tabs are kept on this computer until the {{distro}} host is updated.',
          { distro }
        )
      : null,
    tabsKept === 'host-has-tabs'
      ? t(
          'wslMove.stayedWorkspace.hostHasTabs',
          'Some tabs are kept on this computer because this workspace has tabs of its own. To bring over its terminal and browser tabs, close all tabs here and restart Orca.'
        )
      : null,
    tabsKept === 'not-taken'
      ? t('wslMove.stayedWorkspace.notTaken', 'Some tabs are kept on this computer.')
      : null,
    textOpensAtNextStart
      ? t(
          'wslMove.stayedWorkspace.textAtNextStart',
          'Unsaved edits in this workspace open the next time Orca starts.'
        )
      : null,
    outputKept
      ? t(
          'wslMove.stayedWorkspace.outputKept',
          'Its terminal tabs open with a new shell. Their earlier output stays on this computer.'
        )
      : null,
    chatsKept
      ? t(
          'wslMove.stayedWorkspace.chatsKept',
          'Its chats are in the sidebar, under Moved to WSL hosts.'
        )
      : null
  ].filter((line) => line !== null)
  return (
    <>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </>
  )
}

export function WslMoveStayedWorkspaceNoticeView({
  workspace,
  onClose
}: {
  workspace: WslMoveStayedWorkspace
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      role="status"
      className="flex shrink-0 items-start gap-2 border-t border-border px-3 py-1.5 text-xs text-muted-foreground"
    >
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <WslMoveStayedWorkspaceText workspace={workspace} />
      </div>
      <Button
        variant="ghost"
        size="icon-xs"
        className="-my-1"
        aria-label={t('wslMove.stayedWorkspace.close', 'Close')}
        onClick={onClose}
      >
        <X className="size-3" aria-hidden />
      </Button>
    </div>
  )
}

/** Below the workspace's tabs, so it shows whichever tab is open, or none. */
export function WslMoveStayedWorkspaceNotice({
  worktreeId
}: {
  worktreeId: string | null
}): React.JSX.Element | null {
  const workspace = useStayedWorkspace(worktreeId, { withClosed: false })
  return workspace ? (
    <WslMoveStayedWorkspaceNoticeView
      workspace={workspace}
      onClose={() => closeStayedWorkspaceNotice(workspace)}
    />
  ) : null
}
