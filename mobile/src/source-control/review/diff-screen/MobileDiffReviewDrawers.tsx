import { useMemo, useState } from 'react'
import { useHostUpdateToast } from '../../../host-update-notice/HostUpdateNotice'
import { KeyboardAvoidingView, View } from 'react-native'
import { Copy, Plus, Send } from 'lucide-react-native'
import { getRuntimePathBasename } from '#shared/file-access/cross-platform-path'
import { sendSheetMessage } from './mobile-diff-review-send-copy'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { ActionSheetContent } from '../../../components/sheets/ActionSheetModal'
import { ConfirmContent, useDiscardQuestion } from '../../../components/sheets/ConfirmModal'
import { KeyedBottomDrawer } from '../../../components/bottom-drawer/keyed-bottom-drawer'
import type { ComposerState, SendSheetState } from '../diff-state/mobile-diff-review-screen-model'
import { reviewSheetKey, type ReviewSheet } from '../diff-actions/mobile-diff-review-sheets'
import type { useMobileDiffReviewController } from '../use-mobile-diff-review-controller'
import { mobileDiffReviewStylesSheet } from './mobile-diff-review-screen-styles'
import { TextField } from '../../../components/composer-input/TextField'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../../components/sheets/SheetPrimaryButton'
import { prSheetStylesSheet } from '../pull-request/pr-tab-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileReviewNotesTarget } from '../terminal-delivery/review-terminal-reply-schema'
import { useThemedStyles } from '../../../theme/themed-styles'
import { hostOs } from '../../../platform/host-os'
import { MobileDiffReviewFilesSheet } from './MobileDiffReviewFilesSheet'
import { MobileDiffReviewRangeSheet } from './MobileDiffReviewRangeSheet'
import { mobileDiffReviewFilesSubtitle } from '../diff-state/mobile-diff-review-screen-model'

type Props = {
  controller: ReturnType<typeof useMobileDiffReviewController>
}

type NoteEditing = { busy: boolean; setBusy: (busy: boolean) => void; onCancel: () => void }

export function MobileDiffReviewDrawers({ controller }: Props) {
  const t = useMobileTranslation()
  // A sheet stays as it was through its close, after the request has cleared: its height, and its question.
  const [lastSheet, setLastSheet] = useState(controller.sheet)
  if (controller.sheet && controller.sheet !== lastSheet) {
    setLastSheet(controller.sheet)
  }
  const sheet = controller.sheet ?? lastSheet
  const filesSheet = sheet?.kind === 'files'
  const hasUnsavedEdit =
    sheet?.kind === 'composer' &&
    sheet.composer.mode === 'edit' &&
    controller.composerBody !== sheet.composer.comment.body
  // Kept here: the question takes the editor's place, and a save can still be on its way.
  const [noteBusy, setNoteBusy] = useState(false)
  const guard = useDiscardQuestion({
    unsaved: hasUnsavedEdit,
    subject: t('components.diffReviewDrawers.editNote', 'Edit note'),
    onClose: controller.closeComposer
  })
  // One drawer for every review sheet: iOS cannot present a sheet while another is still closing.
  return (
    <KeyedBottomDrawer
      sheet={controller.sheet}
      sheetKey={reviewSheetKey}
      onClose={(presented) => controller.closeSheet(presented.kind)}
      {...guard.dismissProps}
      fillAvailable={filesSheet}
      contentScrollable={!filesSheet}
      dragContentToDismiss={!filesSheet}
    >
      {(presented) =>
        guard.question ?? (
          <ReviewSheetContent
            controller={controller}
            sheet={presented}
            note={{
              busy: noteBusy,
              setBusy: setNoteBusy,
              onCancel: () => guard.leave(controller.closeComposer)
            }}
          />
        )
      }
    </KeyedBottomDrawer>
  )
}

function ReviewSheetContent({
  controller,
  sheet,
  note
}: Props & { sheet: ReviewSheet; note: NoteEditing }) {
  const t = useMobileTranslation()
  switch (sheet.kind) {
    case 'send':
      return <SendNotesContent controller={controller} load={sheet.load} only={sheet.only} />
    case 'discard':
      return (
        <ConfirmContent
          title={t('components.diffReviewDrawers.discardTitle', 'Discard File')}
          message={t(
            'components.diffReviewDrawers.discardMessage',
            'Discard changes to "{{filePath}}"? This cannot be undone.',
            { filePath: sheet.target.filePath }
          )}
          confirmLabel={t('components.diffReviewDrawers.discard', 'Discard')}
          destructive
          onConfirm={() => {
            controller.closeSheet('discard')
            void controller.discardFile(sheet.target)
          }}
          onCancel={() => controller.closeSheet('discard')}
        />
      )
    case 'composer':
      return <NoteComposerContent controller={controller} composer={sheet.composer} {...note} />
    case 'completion':
      return <CompletionContent controller={controller} />
    case 'range':
      return <MobileDiffReviewRangeSheet key={sheet.noteId} controller={controller} range={sheet} />
    case 'files':
      return (
        <MobileDiffReviewFilesSheet
          queue={controller.filteredQueue}
          currentKey={controller.currentItem?.key ?? null}
          subtitle={mobileDiffReviewFilesSubtitle(
            {
              scope: controller.currentItem?.scope ?? null,
              count: controller.filteredQueue.length,
              viewedCount: controller.reviewedCount
            },
            t
          )}
          onSelect={(item) => {
            controller.selectItem(item)
            controller.closeSheet('files')
          }}
          onToggleViewed={(item) => void controller.toggleItemViewed(item)}
          onClose={() => controller.closeSheet('files')}
        />
      )
  }
}

function SendNotesContent({
  controller,
  load,
  only
}: Props & { load: SendSheetState; only?: readonly string[] }) {
  const t = useMobileTranslation()
  const sendActions = useSendActions(controller, load, only)
  return (
    <ActionSheetContent
      title={t('components.diffReviewDrawers.sendNotes', 'Send Notes')}
      message={sendSheetMessage(t, controller, load)}
      actions={sendActions}
      onClose={() => controller.closeSheet('send')}
    />
  )
}

function useSendActions(
  controller: ReturnType<typeof useMobileDiffReviewController>,
  load: SendSheetState,
  only: readonly string[] | undefined
) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  // New Agent Thread on a computer too old to start one from a phone says so as the shared line.
  const hostUpdateLine = useHostUpdateToast().message
  return useMemo<ActionSheetAction[]>(() => {
    const comments = only
      ? controller.unsentComments.filter((comment) => only.includes(comment.id))
      : controller.unsentComments
    const targets = load.kind === 'ready' || load.kind === 'error' ? load.targets : []
    const chatTitle = (title: string) => title || t('session.terminalTabAgent.chat', 'Chat')
    const chatTitles = targets.flatMap((target) =>
      'sessionId' in target ? [chatTitle(target.title)] : []
    )
    const targetLabel = (target: MobileReviewNotesTarget) => {
      const isChat = 'sessionId' in target
      const title = isChat
        ? chatTitle(target.title)
        : target.title || t('components.diffReviewDrawers.terminal', 'Terminal')
      if (isChat && chatTitles.filter((other) => other === title).length === 1) {
        return title
      }
      return t('components.diffReviewDrawers.terminalLabel', '{{title}} ({{id}})', {
        title,
        id: (isChat ? target.sessionId : target.terminal).slice(0, 6)
      })
    }
    const targetActions = targets.map((target) => ({
      id: target.id,
      label: targetLabel(target),
      renderIcon: () =>
        target.agent ? (
          <MobileAgentIcon agentId={target.agent} size={22} />
        ) : (
          <Send size={22} strokeWidth={1.8} color={colors.textPrimary} />
        ),
      disabled: comments.length === 0,
      skipAutoClose: true,
      onPress: () => void controller.sendNotes(target, comments)
    }))
    return [
      ...targetActions,
      {
        id: 'newAgentSession',
        label: t('components.diffReviewDrawers.newAgentSession', 'New Agent Thread'),
        icon: Plus,
        disabled: comments.length === 0 || controller.agentLaunchAvailability !== 'available',
        ...(controller.agentLaunchAvailability === 'update-required'
          ? { hint: hostUpdateLine }
          : controller.agentLaunchAvailability === 'unverified'
            ? {
                hint: t(
                  'components.diffReviewDrawers.statusUnreadable',
                  "Could not read this host's status. Retrying…"
                )
              }
            : {}),
        skipAutoClose: true,
        onPress: () => void controller.createTerminalAndSend(comments)
      },
      {
        id: 'copyNotes',
        label: t('components.diffReviewDrawers.copyNotes', 'Copy notes'),
        icon: Copy,
        // A sheet for one new note copies that note, not every note in the workspace.
        disabled: only
          ? comments.length === 0
          : controller.screenState.kind !== 'ready' || controller.screenState.comments.length === 0,
        onPress: () => void controller.copyNotes(only ? comments : undefined)
      }
    ]
  }, [colors, controller, hostUpdateLine, load, only, t])
}

function NoteComposerContent({
  controller,
  composer,
  busy,
  setBusy,
  onCancel
}: Props & NoteEditing & { composer: ComposerState }) {
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const prSheetStyles = useThemedStyles(prSheetStylesSheet)
  const t = useMobileTranslation()
  const run = (action: () => Promise<void>) => {
    setBusy(true)
    // A failed save shows in the screen's error line; the sheet stays open with the text.
    void action()
      .catch(() => {})
      .finally(() => setBusy(false))
  }
  return (
    <KeyboardAvoidingView behavior={hostOs() === 'ios' ? 'padding' : undefined}>
      <SheetHeader
        title={
          composer.mode === 'edit'
            ? t('components.diffReviewDrawers.editNote', 'Edit note')
            : t('components.diffReviewDrawers.fileNote', 'File note')
        }
        {...(controller.currentItem
          ? { subtitle: getRuntimePathBasename(controller.currentItem.filePath) }
          : {})}
        leading={{ label: t('common.cancel', 'Cancel'), symbol: 'close', onPress: onCancel }}
        trailing={{
          label: t('common.save', 'Save'),
          symbol: 'check',
          onPress: () => run(controller.saveComposer),
          busy,
          disabled: !controller.composerBody.trim()
        }}
      />
      <View style={prSheetStyles.body}>
        <TextField
          value={controller.composerBody}
          onChangeText={controller.setComposerBody}
          autoFocus
          multiline
          placeholder={t('components.diffReviewDrawers.reviewNote', 'Review note')}
          accessibilityLabel={t('components.diffReviewDrawers.reviewNote', 'Review note')}
          style={styles.rangeField}
        />
        {composer.mode === 'edit' ? (
          <ListGroup>
            <ListRow
              title={t('components.diffReviewDrawers.deleteNote', 'Delete note')}
              destructive
              disabled={busy}
              onPress={() => run(controller.deleteComment)}
            />
          </ListGroup>
        ) : null}
      </View>
    </KeyboardAvoidingView>
  )
}

function CompletionContent({ controller }: Props) {
  const styles = useThemedStyles(mobileDiffReviewStylesSheet)
  const t = useMobileTranslation()
  const fileCount = controller.filteredQueue.length
  const count = controller.screenState.kind === 'ready' ? controller.screenState.comments.length : 0
  const files =
    fileCount === 1
      ? t('components.diffReviewDrawers.viewedFiles_one', '{{count}} file viewed', {
          count: fileCount
        })
      : t('components.diffReviewDrawers.viewedFiles_other', '{{count}} files viewed', {
          count: fileCount
        })
  const notes =
    count === 1
      ? t('components.diffReviewDrawers.notes_one', '{{count}} note', { count })
      : t('components.diffReviewDrawers.notes_other', '{{count}} notes', { count })
  return (
    <>
      <SheetHeader
        title={t('components.diffReviewDrawers.allViewedTitle', 'All files viewed')}
        subtitle={`${files} · ${notes}`}
      />
      {/* With every note sent there is nothing to send, so no button. */}
      {controller.unsentComments.length > 0 ? (
        <View style={styles.drawerButtonRow}>
          <SheetPrimaryButton
            label={t('components.diffReviewDrawers.sendNotes', 'Send Notes')}
            icon={Send}
            accessibilityLabel={t(
              'components.diffReviewDrawers.sendNotesLabel',
              'Send notes to agent'
            )}
            onPress={() => void controller.openSendSheet()}
          />
        </View>
      ) : null}
    </>
  )
}
