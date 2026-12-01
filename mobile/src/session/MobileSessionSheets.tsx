import type { useMobileChatHandoff } from './native-chat/history/use-mobile-chat-handoff'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { getRepoIdFromWorktreeId } from '../../../src/shared/worktree/id'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { Copy, FileText, RefreshCw } from 'lucide-react-native'
import { MobileSessionTerminalLayoutSheet } from '../terminal/session/pane-layout/MobileSessionTerminalLayoutSheet'
import { QuickCommandsSheet } from '../terminal/quick-commands/QuickCommandsSheet'
import { triggerError } from '../platform/haptics/haptics'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { MobileTerminalRenameModal } from '../terminal/session/tab-actions/MobileTerminalRenameModal'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { CustomKeyModal } from '../terminal/shortcuts/settings/CustomKeyModal'
import { MobileDictationSetupSheet } from '../dictation/setup/MobileDictationSetupSheet'
import { useWorkspaceOnPairedHost } from '../navigation/workspace-execution-host'
import { MobileSessionBrowserTabSheet } from './MobileSessionBrowserTabSheet'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileAgentSessionTabActionSheet } from './tabs/MobileAgentSessionTabActionSheet'
import { MobileTerminalTabActionSheet } from './tabs/MobileTerminalTabActionSheet'
import { mobileSessionTabMenuHeader } from './tabs/MobileSessionTabMark'
import { MobileSessionBotSheet } from './MobileSessionBotSheet'
import { MobileSessionLeaveDraftsSheet } from './MobileSessionLeaveDraftsSheet'
import { MobileNewTabSheet } from './tabs/MobileNewTabSheet'
import { MobileNewHomeChatConfirm } from './MobileNewHomeChatConfirm'
import {
  MobileBrowserProfilePicker,
  useMobileNewBrowserProfile
} from './tabs/MobileBrowserProfilePicker'
import { MobileSessionTextSizeSheet } from './MobileSessionTextSizeSheet'
import { useMobileWindowsShellChoices } from '../terminal/session/creation/mobile-windows-shell-choices'

export function MobileSessionSheets({
  controller,
  handoff
}: {
  controller: MobileSessionController
  handoff: ReturnType<typeof useMobileChatHandoff>
}) {
  const t = useMobileTranslation()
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
    markdownActionTarget,
    setMarkdownActionTarget,
    fileActionTarget,
    setFileActionTarget,
    browserActionTarget,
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
    quickCommandsSupported,
    showToast,
    readFileTab,
    discardMarkdownLocalContent,
    copyMarkdownText,
    markdownDocs,
    confirmDiscardMarkdown,
    handleDeleteCustomKey,
    handleCreateTerminal,
    launchQuickCommand,
    handleCreateMarkdownNote,
    handleCreateBrowser,
    bulkCloseConfirm,
    closeWithBulkActions,
    createTabAgentStatusRow,
    createTabAgentOptions,
    createTabAgentSurfaceChoice,
    sendDiffNotesAgentActions
  } = controller
  const clipboard = useClipboardWriter()
  const copyTabPathAction = (
    target: { filePath: string; relativePath: string } | null,
    dismiss: () => void
  ): ActionSheetAction[] => {
    const path = target ? target.filePath || target.relativePath : ''
    return path
      ? [
          {
            id: 'copyPath',
            label: t('session.sheets.copyPath', 'Copy path'),
            icon: FileText,
            onPress: () => {
              dismiss()
              void clipboard.writeText(path).then(
                () => showToast(t('session.useMarkdownActions.pathCopied', 'Path copied')),
                () => {
                  triggerError()
                  showToast(
                    t('session.useMarkdownActions.copyPathFailed', "Couldn't copy path"),
                    1500
                  )
                }
              )
            }
          }
        ]
      : []
  }
  const markdownActionDoc = markdownActionTarget
    ? markdownDocs.get(markdownActionTarget.id)
    : undefined
  const onPairedHost = useWorkspaceOnPairedHost()
  // The host owns which shells it would start here, as desktop's menu does for its own projects.
  const terminalShells = useMobileWindowsShellChoices({
    client,
    sheetOpen: showCreateTabDrawer,
    worktreeId
  })
  const browserProfile = useMobileNewBrowserProfile(
    client,
    (showCreateTabDrawer && !isFloatingWorkspaceRoute && browserScreencastSupported === true) ||
      browserActionTarget != null
  )
  return (
    <>
      <MobileSessionBotSheet controller={controller} />
      <MobileSessionTerminalLayoutSheet
        controller={controller}
        visible={showTerminalLayout}
        onClose={() => setShowTerminalLayout(false)}
      />
      <MobileSessionTextSizeSheet controller={controller} />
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
        agentPromptMaxLength={controller.quickCommandAgentPromptMaxLength}
        onLaunch={launchQuickCommand}
      />
      <MobileNewHomeChatConfirm controller={controller} />
      <MobileNewTabSheet
        visible={showCreateTabDrawer}
        workspaceName={worktreeName}
        agentOptions={createTabAgentOptions}
        surfaceChoice={createTabAgentSurfaceChoice}
        agentStatusRow={createTabAgentStatusRow}
        bot={controller.botNewTabActions}
        // Why: browser/markdown creation resolve a real worktree on the host
        // (browser.tabCreate, files.createFile); the floating sentinel is
        // terminal-only over RPC, so those options hide there.
        canCreateBrowser={!isFloatingWorkspaceRoute}
        browserProfileLabel={browserProfile.newTabLabel}
        onChooseBrowserProfile={() => browserProfile.setPickerOpen(true)}
        canCreateMarkdownNote={!isFloatingWorkspaceRoute && onPairedHost}
        onClose={() => setShowCreateTabDrawer(false)}
        onCreateAgent={(agent, nativeChatDefault) =>
          void handleCreateTerminal(agent, undefined, nativeChatDefault)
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
      <MobileTerminalTabActionSheet controller={controller} />
      <ActionSheetModal
        visible={markdownActionTarget != null}
        {...mobileSessionTabMenuHeader(markdownActionTarget, t)}
        groupDestructive
        title={markdownActionTarget?.title || t('session.sheets.markdown', 'Markdown')}
        actions={[
          // Copies what the phone shows, edits included, and leaves the draft in place.
          ...(markdownActionDoc?.status === 'ready'
            ? [
                {
                  id: 'copy',
                  label: markdownActionDoc.truncated
                    ? t('session.markdownReader.copyLoaded', 'Copy loaded')
                    : t('common.copy', 'Copy'),
                  icon: Copy,
                  onPress: () => void copyMarkdownText(markdownActionDoc.localContent)
                }
              ]
            : []),
          ...copyTabPathAction(markdownActionTarget, () => setMarkdownActionTarget(null)),
          {
            id: 'refresh',
            label: t('common.refresh', 'Refresh'),
            icon: RefreshCw,
            // Why: dirty refresh opens ConfirmModal; wait for this sheet's native
            // Modal to unmount first (same dual-Modal race as tab Rename, #10331).
            closeBeforePress: true,
            onPress: () => {
              const target = markdownActionTarget
              if (target) {
                discardMarkdownLocalContent(target)
              }
            }
          },
          ...closeWithBulkActions(markdownActionTarget, () => setMarkdownActionTarget(null))
        ]}
        onClose={() => setMarkdownActionTarget(null)}
      />
      <ActionSheetModal
        visible={fileActionTarget != null}
        {...mobileSessionTabMenuHeader(fileActionTarget, t)}
        groupDestructive
        title={fileActionTarget?.title || t('session.sheets.file', 'File')}
        actions={[
          ...copyTabPathAction(fileActionTarget, () => setFileActionTarget(null)),
          {
            id: 'refresh',
            label: t('common.refresh', 'Refresh'),
            icon: RefreshCw,
            onPress: () => {
              const target = fileActionTarget
              setFileActionTarget(null)
              if (target) {
                void readFileTab(target)
              }
            }
          },
          ...closeWithBulkActions(fileActionTarget, () => setFileActionTarget(null))
        ]}
        onClose={() => setFileActionTarget(null)}
      />
      <MobileSessionBrowserTabSheet
        controller={controller}
        profileLabel={browserProfile.tabLabel(browserActionTarget?.browserProfileId)}
      />
      <MobileBrowserProfilePicker
        choice={browserProfile}
        // Back to the new-tab sheet, where the chosen profile now shows.
        onAfterClose={() => setShowCreateTabDrawer(true)}
      />
      <MobileAgentSessionTabActionSheet
        controller={controller}
        handoff={handoff}
        workspaceOnPairedHost={onPairedHost}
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
      <MobileTerminalRenameModal controller={controller} />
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
}
