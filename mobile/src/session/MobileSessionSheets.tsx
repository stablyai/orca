import { memo } from 'react'
import { useMobileSavedPromptInsertion } from './use-mobile-saved-prompt-insertion'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { getRepoIdFromWorktreeId } from '../../../src/shared/worktree/id'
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
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionBotItemsHost } from './MobileSessionBotItemsHost'
import {
  MobileSessionLeaveDraftsSheet,
  type MobileSessionLeaveDraftsSheetController
} from './MobileSessionLeaveDraftsSheet'
import { MobileNewTabSheet } from './tabs/MobileNewTabSheet'
import {
  MobileNewHomeChatConfirm,
  type MobileNewHomeChatConfirmController
} from './MobileNewHomeChatConfirm'
import {
  MobileBrowserProfilePicker,
  useMobileNewBrowserProfile
} from './tabs/MobileBrowserProfilePicker'
import { useMobileWindowsShellChoices } from '../terminal/session/creation/mobile-windows-shell-choices'
import type { MobileSessionBotItemsHostController } from './mobile-session-bot-items-host-controller'

export type MobileSessionSheetsController = Pick<
  MobileSessionController,
  | 'worktreeId'
  | 'isFolderWorkspaceRoute'
  | 'isFloatingWorkspaceRoute'
  | 'client'
  | 'worktreeName'
  | 'pendingDiffNotesDelivery'
  | 'setPendingDiffNotesDelivery'
  | 'showCreateTabDrawer'
  | 'setShowCreateTabDrawer'
  | 'showQuickCommands'
  | 'setShowQuickCommands'
  | 'showTerminalLayout'
  | 'setShowTerminalLayout'
  | 'discardMarkdownTarget'
  | 'setDiscardMarkdownTarget'
  | 'setCustomKeys'
  | 'showCustomKeyModal'
  | 'setShowCustomKeyModal'
  | 'deleteKeyTarget'
  | 'setDeleteKeyTarget'
  | 'showDictationSetup'
  | 'closeDictationSetup'
  | 'browserScreencastSupported'
  | 'browserHostSupport'
  | 'quickCommandsSupported'
  | 'showToast'
  | 'confirmDiscardMarkdown'
  | 'handleDeleteCustomKey'
  | 'handleCreateTerminal'
  | 'launchQuickCommand'
  | 'handleCreateMarkdownNote'
  | 'handleCreateBrowser'
  | 'bulkCloseConfirm'
  | 'createTabAgentStatusRow'
  | 'createTabAgentOptions'
  | 'createTabAgentSurfaceChoice'
  | 'sendDiffNotesAgentActions'
  | 'worktreeHostId'
  | 'quickCommandAgentPromptMaxLength'
  | 'botNewTabActions'
> &
  MobileSessionBotItemsHostController &
  MobileSessionTerminalLayoutSheetController &
  MobileNewHomeChatConfirmController &
  MobileSessionLeaveDraftsSheetController &
  MobileSessionTabRenameModalController

export const MobileSessionSheets = memo(function MobileSessionSheets({
  controller
}: {
  controller: MobileSessionSheetsController
}) {
  const t = useMobileTranslation()
  const insertPrompt = useMobileSavedPromptInsertion(controller)
  const {
    worktreeId,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    client,
    worktreeName,
    pendingDiffNotesDelivery,
    setPendingDiffNotesDelivery,
    showCreateTabDrawer,
    setShowCreateTabDrawer,
    showQuickCommands,
    setShowQuickCommands,
    showTerminalLayout,
    setShowTerminalLayout,
    discardMarkdownTarget,
    setDiscardMarkdownTarget,
    setCustomKeys,
    showCustomKeyModal,
    setShowCustomKeyModal,
    deleteKeyTarget,
    setDeleteKeyTarget,
    showDictationSetup,
    closeDictationSetup,
    browserScreencastSupported,
    browserHostSupport,
    quickCommandsSupported,
    showToast,
    confirmDiscardMarkdown,
    handleDeleteCustomKey,
    handleCreateTerminal,
    launchQuickCommand,
    handleCreateMarkdownNote,
    handleCreateBrowser,
    bulkCloseConfirm,
    createTabAgentStatusRow,
    createTabAgentOptions,
    createTabAgentSurfaceChoice,
    sendDiffNotesAgentActions
  } = controller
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
        visible={showQuickCommands && quickCommandsSupported === true}
        onClose={() => setShowQuickCommands(false)}
        client={client}
        repoId={
          isFolderWorkspaceRoute || isFloatingWorkspaceRoute
            ? null
            : getRepoIdFromWorktreeId(worktreeId) || null
        }
        repoName={worktreeName || null}
        executionHostId={controller.worktreeHostId}
        agentPromptMaxLength={controller.quickCommandAgentPromptMaxLength}
        onLaunch={launchQuickCommand}
        onInsertPrompt={insertPrompt}
      />
      <MobileNewHomeChatConfirm controller={controller} />
      <MobileNewTabSheet
        visible={showCreateTabDrawer}
        workspaceName={worktreeName}
        agentOptions={createTabAgentOptions}
        surfaceChoice={createTabAgentSurfaceChoice}
        agentStatusRow={createTabAgentStatusRow}
        bot={controller.botNewTabActions}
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
              ? { chatOnly: true }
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
        // A blank tab opens with its address field focused, so there's no URL to ask for first.
        onCreateBrowser={() =>
          void handleCreateBrowser(undefined, browserProfile.profileId ?? undefined)
        }
        onCreateMarkdownNote={() => void handleCreateMarkdownNote()}
      />
      <ActionSheetModal
        visible={pendingDiffNotesDelivery !== null}
        centeredTitle
        title={t('session.sheets.sendReviewNotes', 'Send review notes')}
        message={t('session.sheets.notesHint', 'Choose an agent session for the current notes.')}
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
      <MobileSessionLeaveDraftsSheet controller={controller} />
      <ConfirmModal
        visible={discardMarkdownTarget != null}
        title={t('session.sheets.discardChanges', 'Discard changes')}
        message={t(
          'session.sheets.discardMessage',
          'Replace the phone draft with the latest desktop file?'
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
