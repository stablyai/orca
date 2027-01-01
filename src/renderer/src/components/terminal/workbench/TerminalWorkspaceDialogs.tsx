import { basename } from '../../../lib/path'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ignoreHeldKey, ignoreRepeatedClick } from '@/components/ui/held-key-guard'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useModalReturnFocus } from '@/lib/pane-manager/pane-focus/useModalReturnFocus'
import type { TerminalController } from './use-terminal-controller'

export function TerminalWorkspaceDialogs({
  controller
}: {
  controller: TerminalController
}): React.JSX.Element {
  const t = useTranslate()
  const {
    cancelNativeWindowClose,
    confirmNativeWindowClose,
    handleSaveDialogCancel,
    handleSaveDialogDiscard,
    handleSaveDialogSave,
    saveDialogFile,
    saveDialogFileId,
    setWindowCloseDialogOpen,
    windowCloseDialogKind,
    windowCloseDialogOpen
  } = controller
  const saveBlockedReason = useWorkspaceMemberReason(
    saveDialogFile?.runtimeEnvironmentId === null ? null : (saveDialogFile?.worktreeId ?? null)
  )
  // No Radix trigger, so dismissing would leave focus on the body; Save and Don't Save close the file instead.
  const { captureReturnFocus, skipReturnFocus, rearmReturnFocus } = useModalReturnFocus(
    saveDialogFileId !== null,
    { preferCapturedElement: 'only' }
  )
  const cancelSaveDialog = (): void => {
    // An earlier Don't Save may have moved straight on to this file's prompt.
    rearmReturnFocus()
    handleSaveDialogCancel()
  }
  return (
    <>
      <Dialog
        open={saveDialogFileId !== null}
        onOpenChange={(open) => {
          if (!open) {
            cancelSaveDialog()
          }
        }}
      >
        {/* Why: close/quit prompts can open while a menu or status-bar popover (z-[60]..z-[70]) stays open. */}
        <DialogContent
          size="confirm"
          showCloseButton
          scrollable
          className="z-[80]"
          overlayClassName="z-[80]"
          // The next file's question opens in the same place.
          onMouseDownCapture={ignoreRepeatedClick}
          onClickCapture={ignoreRepeatedClick}
          onOpenAutoFocus={captureReturnFocus}
        >
          <DialogHeader>
            <DialogTitle>{t('auto.components.Terminal.21295c6b8c', 'Unsaved Changes')}</DialogTitle>
            <DialogDescription className="break-words">
              {saveDialogFile
                ? t(
                    'auto.components.Terminal.61ed600d29',
                    '"{{value0}}" has unsaved changes. Do you want to save before closing?',
                    { value0: basename(saveDialogFile.relativePath) }
                  )
                : t('auto.components.Terminal.46e08bc5c8', 'This file has unsaved changes.')}
              {saveBlockedReason ? <span className="block pt-1">{saveBlockedReason}</span> : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={cancelSaveDialog}>
              {t('auto.components.Terminal.f82e9f02df', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onKeyDown={ignoreHeldKey(undefined)}
              onClick={() => {
                skipReturnFocus()
                void handleSaveDialogDiscard()
              }}
            >
              {t('auto.components.Terminal.0037b21794', "Don't Save")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={saveBlockedReason !== null}
              onKeyDown={ignoreHeldKey(undefined)}
              onClick={() => {
                skipReturnFocus()
                void handleSaveDialogSave()
              }}
            >
              {t('auto.components.Terminal.cd51e28d8b', 'Save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={windowCloseDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            cancelNativeWindowClose()
          }
        }}
      >
        {/* Why: native window close or quit can fire while a menu or status-bar popover (z-[60]..z-[70]) stays open. */}
        <DialogContent
          size="confirm"
          scrollable
          className="z-[80]"
          overlayClassName="z-[80]"
          // Opens where the last "Unsaved Changes" question was.
          onMouseDownCapture={ignoreRepeatedClick}
          onClickCapture={ignoreRepeatedClick}
        >
          <DialogHeader>
            <DialogTitle>{t('auto.components.Terminal.2fa9c69ff3', 'Close Window?')}</DialogTitle>
            <DialogDescription>
              {windowCloseDialogKind === 'unverifiable'
                ? t(
                    'auto.components.Terminal.b7c1f0a934',
                    'A remote host could not be reached, so Orca cannot tell whether work is still running there. Close the window anyway?'
                  )
                : t(
                    'auto.components.Terminal.93c2e9d845',
                    'There is running work in chats or terminals. Close the window anyway?'
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={cancelNativeWindowClose}>
              {t('auto.components.Terminal.f82e9f02df', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              autoFocus
              onClick={() => {
                setWindowCloseDialogOpen(false)
                void confirmNativeWindowClose()
              }}
            >
              {t('auto.components.Terminal.73768427cf', 'Close')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
