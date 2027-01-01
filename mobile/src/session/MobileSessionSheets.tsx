import type { MobileSessionGroups } from './mobile-session-groups'
import { memo } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { Copy } from 'lucide-react-native'
import {
  MobileSessionTerminalLayoutSheet,
  type MobileSessionTerminalLayoutSheetController
} from '../terminal/session/pane-layout/MobileSessionTerminalLayoutSheet'
import { QuickCommandsSheet } from '../terminal/quick-commands/QuickCommandsSheet'
import { triggerError } from '../platform/haptics/haptics'
import { ActionSheetModal } from '../components/sheets/ActionSheetModal'
import {
  MobileSessionTabRenameModal,
  type MobileSessionTabRenameModalController
} from './tabs/MobileSessionTabRenameModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { CustomKeyModal } from '../terminal/shortcuts/settings/CustomKeyModal'
import { MobileDictationSetupSheet } from '../dictation/setup/MobileDictationSetupSheet'
import { useWorkspaceOnPairedHost } from '../navigation/workspace-execution-host'
import { MobileSessionBotItemsHost } from './MobileSessionBotItemsHost'
import {
  MobileSessionUnsavedNotesSheet,
  type MobileSessionUnsavedNotesSheetController
} from './MobileSessionUnsavedNotesSheet'
import { MobileNewTabSheet } from './tabs/MobileNewTabSheet'
import {
  MobileNewHomeChatConfirm,
  type MobileNewHomeChatConfirmController
} from './MobileNewHomeChatConfirm'
import {
  MobileBotHomeClearConfirm,
  type MobileBotHomeClearConfirmController
} from './MobileBotHomeClearConfirm'
import {
  MobileBrowserProfilePicker,
  useMobileNewBrowserProfile
} from './tabs/MobileBrowserProfilePicker'
import { useMobileWindowsShellChoices } from '../terminal/session/creation/mobile-windows-shell-choices'
import type { MobileSessionBotItemsHostController } from './mobile-session-bot-items-host-controller'

export type MobileSessionSheetsController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'workspace'
  | 'keyPreferences'
  | 'documents'
  | 'diffNotes'
  | 'sheets'
  | 'dictationSettings'
  | 'hostFeatures'
  | 'feedback'
  | 'dictationControls'
  | 'markdownActions'
  | 'keyboardState'
  | 'attachments'
  | 'terminalCreate'
  | 'contentCreate'
  | 'bulkClose'
  | 'panelRoutes'
  | 'bot'
> &
  MobileSessionBotItemsHostController &
  MobileSessionTerminalLayoutSheetController &
  MobileNewHomeChatConfirmController &
  MobileBotHomeClearConfirmController &
  MobileSessionUnsavedNotesSheetController &
  MobileSessionTabRenameModalController

export const MobileSessionSheets = memo(function MobileSessionSheets({
  controller,
  onShowNote
}: {
  controller: MobileSessionSheetsController
  /** Uncovers the session for a note that could not be saved. */
  onShowNote: () => void
}) {
  const t = useMobileTranslation()
  const { worktreeId, isFolderWorkspaceRoute, isFloatingWorkspaceRoute } = controller.route
  const { client } = controller.connection
  const { worktreeName } = controller.workspace
  const { pendingDiffNotesDelivery, setPendingDiffNotesDelivery } = controller.diffNotes
  const {
    showCreateTabDrawer,
    setShowCreateTabDrawer,
    showQuickCommands,
    setShowQuickCommands,
    showTerminalLayout,
    setShowTerminalLayout,
    headerMoreActionsTarget
  } = controller.sheets
  const { discardMarkdownTarget, setDiscardMarkdownTarget } = controller.documents
  const {
    setCustomKeys,
    showCustomKeyModal,
    setShowCustomKeyModal,
    deleteKeyTarget,
    setDeleteKeyTarget
  } = controller.keyPreferences
  const { showDictationSetup } = controller.dictationSettings
  const { closeDictationSetup } = controller.dictationControls
  const { browserScreencastSupported, browserHostSupport, quickCommandsSupported } =
    controller.hostFeatures
  const { showToast } = controller.feedback
  const { confirmDiscardMarkdown } = controller.markdownActions
  const { handleDeleteCustomKey } = controller.keyboardState
  const { handleCreateTerminal, launchQuickCommand } = controller.terminalCreate
  const { handleCreateMarkdownNote, handleCreateBrowser } = controller.contentCreate
  const { bulkCloseConfirm } = controller.bulkClose
  const { createTabAgentStatusRow, sendDiffNotesAgentActions } = controller.panelRoutes
  const { createTabAgentOptions, createTabAgentSurfaceChoice } = controller.attachments
  const clipboard = useClipboardWriter()
  const onPairedHost = useWorkspaceOnPairedHost()
  // The host owns which shells it would start here, as desktop's menu does for its own projects.
  const terminalShells = useMobileWindowsShellChoices({
    client,
    sheetOpen: showCreateTabDrawer,
    worktreeId
  })
  const canCreateBrowser =
    !isFloatingWorkspaceRoute ||
    (browserHostSupport.floatingWorkspace && browserScreencastSupported === true)
  const browserProfile = useMobileNewBrowserProfile(
    client,
    showCreateTabDrawer && canCreateBrowser && browserScreencastSupported === true
  )
  return (
    <>
      <MobileSessionBotItemsHost controller={controller} />
      <MobileSessionTerminalLayoutSheet
        controller={controller}
        visible={showTerminalLayout}
        onClose={() => setShowTerminalLayout(false)}
      />
      <QuickCommandsSheet
        visible={showQuickCommands}
        worktreeId={worktreeId}
        clientId={controller.connection.clientId}
        setVisible={setShowQuickCommands}
        available={
          controller.connection.presentedConnState === 'connected' &&
          quickCommandsSupported === true
        }
        menuOpen={
          headerMoreActionsTarget !== null && !isFolderWorkspaceRoute && !isFloatingWorkspaceRoute
        }
        client={client}
        repoId={
          isFolderWorkspaceRoute || isFloatingWorkspaceRoute
            ? null
            : getRepoIdFromWorktreeId(worktreeId) || null
        }
        repoName={worktreeName || null}
        executionHostId={controller.workspace.worktreeHostId}
        agentPromptMaxLength={controller.hostFeatures.quickCommandAgentPromptMaxLength}
        onLaunch={launchQuickCommand}
      />
      <MobileNewHomeChatConfirm controller={controller} />
      <MobileBotHomeClearConfirm controller={controller} />
      <MobileNewTabSheet
        visible={showCreateTabDrawer}
        workspaceName={worktreeName}
        agentOptions={createTabAgentOptions}
        surfaceChoice={createTabAgentSurfaceChoice}
        agentStatusRow={createTabAgentStatusRow}
        bot={controller.bot.botNewTabActions}
        canCreateBrowser={canCreateBrowser}
        browserProfileLabel={browserProfile.newTabLabel}
        onChooseBrowserProfile={() => browserProfile.setPickerOpen(true)}
        // Why: files.createFile resolves a real worktree on the host; the floating sentinel has none.
        canCreateMarkdownNote={!isFloatingWorkspaceRoute && onPairedHost}
        onClose={() => setShowCreateTabDrawer(false)}
        onCreateAgent={(option) =>
          void handleCreateTerminal(
            option.agent,
            option.chatOnly
              ? { chatOnly: true, ...(option.custom ? { agentLabel: option.label } : {}) }
              : option.terminalView
                ? { terminalView: true }
                : undefined,
            option.nativeChatDefault
          )
        }
        terminalShells={terminalShells}
        onCreateTerminal={(shell) =>
          void handleCreateTerminal(undefined, shell ? { shell } : undefined)
        }
        onCreateBrowser={() =>
          void handleCreateBrowser(undefined, browserProfile.profileId ?? undefined)
        }
        onCreateMarkdownNote={() => void handleCreateMarkdownNote()}
      />
      <ActionSheetModal
        visible={pendingDiffNotesDelivery !== null}
        centeredTitle
        title={t('session.sheets.sendReviewNotes', 'Send review notes')}
        message={t('session.sheets.notesHint', 'Choose an agent thread for the current notes.')}
        actions={[
          ...sendDiffNotesAgentActions,
          {
            id: 'copyNotes',
            label: t('session.sheets.copyNotes', 'Copy notes'),
            icon: Copy,
            onPress: () => {
              const delivery = pendingDiffNotesDelivery
              setPendingDiffNotesDelivery(null)
              if (!delivery) {
                return
              }
              void clipboard
                .writeText(delivery.prompt)
                .then(() => showToast(t('session.sheets.notesCopied', 'Notes copied')))
                .catch(() => {
                  triggerError()
                  showToast(t('session.sheets.copyNotesFailed', "Couldn't copy notes"), 1500)
                })
            }
          }
        ]}
        onClose={() => setPendingDiffNotesDelivery(null)}
      />
      <MobileBrowserProfilePicker
        choice={browserProfile}
        // Back to the new-tab sheet, where the chosen profile now shows.
        onAfterClose={() => setShowCreateTabDrawer(true)}
      />
      <MobileSessionUnsavedNotesSheet controller={controller} onShowNote={onShowNote} />
      <ConfirmModal
        visible={discardMarkdownTarget != null}
        title={t('session.sheets.discardChanges', 'Discard changes')}
        message={t(
          'session.sheets.discardMessage',
          'Replace the phone draft with the latest file from your computer?'
        )}
        confirmLabel={t('session.sheets.discard', 'Discard')}
        destructive
        onConfirm={confirmDiscardMarkdown}
        onCancel={() => setDiscardMarkdownTarget(null)}
      />
      <ConfirmModal {...bulkCloseConfirm} />
      <MobileSessionTabRenameModal controller={controller} />
      <CustomKeyModal
        visible={showCustomKeyModal}
        onClose={() => setShowCustomKeyModal(false)}
        onKeysChanged={setCustomKeys}
      />
      <MobileDictationSetupSheet
        visible={showDictationSetup}
        client={client}
        onClose={closeDictationSetup}
        onReady={closeDictationSetup}
      />
      <ActionSheetModal
        visible={deleteKeyTarget != null}
        centeredTitle
        title={deleteKeyTarget?.label ?? t('session.sheets.shortcut', 'Shortcut')}
        message={t('session.sheets.removeShortcutMessage', 'Remove this custom shortcut?')}
        actions={[
          {
            id: 'remove',
            label: t('common.remove', 'Remove'),
            destructive: true,
            onPress: () => {
              if (deleteKeyTarget) {
                void handleDeleteCustomKey(deleteKeyTarget)
              }
              setDeleteKeyTarget(null)
            }
          }
        ]}
        onClose={() => setDeleteKeyTarget(null)}
      />
    </>
  )
})
