import { VideoTabSendMenu, type VideoTabSendProps } from './video/VideoTabSendMenu'
import { ArrowLeft, Check, X } from 'lucide-react'
import { toast } from 'sonner'
import { hasCustomTitleBar, hasMacTrafficLights } from '@/app-shell/chrome/app-window-chrome'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { nativeChatNotesText } from './native-chat-media-notes'
import { nativeChatNotesWithUnadded } from './native-chat-notes-copy'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'

export function NativeChatMediaViewerTopBar({
  title,
  videoContext,
  videoTab,
  sendNotes,
  retryImage,
  editor,
  onClose
}: {
  title: string
  videoContext?: 'chat' | 'tab'
  videoTab?: VideoTabSendProps['videoTab']
  sendNotes?: VideoTabSendProps['notes']
  retryImage?: () => void
  editor: NativeChatNotesEditor
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isFullScreen = useAppStoreKey('isFullScreen')
  const reserveMacTrafficLights = hasMacTrafficLights && !isFullScreen
  const hasChanges =
    editor.hasUnadded || (videoContext === 'tab' ? editor.canUndo : editor.notes.length > 0)
  const closeLabel =
    !videoContext && editor.notes.length > 0
      ? t('components.native-chat.notes.closeAndAdd', 'Close and add notes to message')
      : t('components.native-chat.notes.close', 'Close')

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 top-0 z-20 flex h-11 items-center gap-2 pr-3',
        reserveMacTrafficLights ? 'pl-0' : 'pl-4'
      )}
    >
      {reserveMacTrafficLights ? <div className="titlebar-traffic-light-pad" aria-hidden /> : null}
      <div
        className="pointer-events-auto min-w-0 truncate text-xs font-medium text-media-canvas-foreground/80"
        title={title}
      >
        {title}
      </div>
      <div className="flex-1" />
      {retryImage ? (
        <div
          role="status"
          className="pointer-events-auto flex min-w-0 items-center gap-1 text-xs text-media-canvas-foreground"
        >
          <span className="truncate">
            {t('components.native-chat.imageGallery.loadFailed', "Couldn't load {{name}}", {
              name: title
            })}
          </span>
          <Button type="button" variant="media-tool" size="xs" onClick={retryImage}>
            {t('common.retry', 'Retry')}
          </Button>
          {editor.notes.length > 0 || editor.hasUnadded ? (
            <CopyTextButton
              variant="media-tool"
              size="xs"
              showLabel
              text={nativeChatNotesText(title, nativeChatNotesWithUnadded(editor), null)}
              label={t('components.native-chat.notes.copyNotes', 'Copy notes')}
              onCopyError={() =>
                toast.error(
                  t('components.native-chat.notes.notesCopyFailed', 'Couldn’t copy the notes.')
                )
              }
            />
          ) : null}
        </div>
      ) : null}
      {videoContext && hasChanges && !editor.locked ? (
        <span className="hidden shrink-0 text-xs text-media-paper-muted sm:inline">
          {t('components.native-chat.notes.unsavedChanges', 'Unsaved changes')}
        </span>
      ) : null}
      {videoTab && sendNotes?.length ? (
        <VideoTabSendMenu videoTab={videoTab} notes={sendNotes} onClose={onClose} />
      ) : null}
      {videoContext === 'chat' ? (
        <Button
          type="button"
          className="pointer-events-auto"
          variant={hasChanges ? 'default' : 'media-tool'}
          size="sm"
          disabled={editor.locked}
          onClick={onClose}
        >
          {hasChanges ? <Check /> : <ArrowLeft />}
          {hasChanges
            ? t('components.native-chat.notes.saveAndReturn', 'Save & return to chat')
            : t('components.native-chat.notes.backToChat', 'Back to chat')}
        </Button>
      ) : (
        <Button
          type="button"
          className="pointer-events-auto"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          variant="media-tool"
          size="icon-sm"
        >
          <X className="size-3.5" />
        </Button>
      )}
      {hasCustomTitleBar ? <div className="window-controls-titlebar-spacer" aria-hidden /> : null}
    </div>
  )
}
