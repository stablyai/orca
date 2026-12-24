import { useState } from 'react'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { TextInputSheetContent } from '../../components/sheets/TextInputModal'
import { useDraftRenameSheet } from '../../components/rename/use-draft-rename-sheet'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useWorkspaceHostName } from '../../worktree/execution-hosts/use-workspace-host-name'
import type { MobileSessionController } from '../use-mobile-session-controller'

export type MobileSessionTabRenameModalController = Pick<
  MobileSessionController,
  | 'hostId'
  | 'renameTarget'
  | 'setRenameTarget'
  | 'handleRename'
  | 'terminalRenameWrite'
  | 'chatRenameWrite'
>

/** Renames a terminal or a chat; the desktop's name is the one every client shows. */
export function MobileSessionTabRenameModal({
  controller
}: {
  controller: MobileSessionTabRenameModalController
}) {
  const t = useMobileTranslation()
  const { hostId, renameTarget, setRenameTarget, handleRename } = controller
  // The sheet keeps its words while it slides away.
  const [shown, setShown] = useState(renameTarget)
  if (renameTarget && renameTarget !== shown) {
    setShown(renameTarget)
  }
  const chat = shown !== null && 'sessionId' in shown
  const sheet = useDraftRenameSheet({
    draftKey: !renameTarget
      ? null
      : 'sessionId' in renameTarget
        ? `chat-rename:${hostId}:${renameTarget.sessionId}`
        : `terminal-rename:${hostId}:${renameTarget.handle}`,
    currentName: renameTarget?.title ?? '',
    blockedOffline: (chat ? controller.chatRenameWrite : controller.terminalRenameWrite)
      .blockedOffline,
    hostName: useWorkspaceHostName(hostId),
    failureMessage: (reason) =>
      chat
        ? t('session.sheets.renameChatFailed', "Couldn't rename the chat. {{reason}}", { reason })
        : t('session.sheets.renameTerminalFailed', "Couldn't rename the terminal. {{reason}}", {
            reason
          }),
    // Closes the sheet itself once the desktop accepts.
    rename: handleRename
  })

  return (
    <BottomDrawer visible={renameTarget != null} onClose={() => setRenameTarget(null)}>
      <TextInputSheetContent
        title={
          chat
            ? t('session.sheets.renameChat', 'Rename chat')
            : t('session.sheets.renameTerminal', 'Rename terminal')
        }
        placeholder={
          chat
            ? t('session.sheets.chatName', 'Chat name')
            : t('session.sheets.terminalName', 'Terminal name')
        }
        {...sheet.sheetProps}
        onSubmit={(title) => void sheet.submit(title)}
        onCancel={() => setRenameTarget(null)}
      />
    </BottomDrawer>
  )
}
