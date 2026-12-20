import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, FileText, Link, Share } from 'lucide-react-native'
import { getRuntimePathBasename } from '../../../../../src/shared/file-access/cross-platform-path'
import { MobileMarkdownLinksContext } from '../../../components/markdown/links/mobile-markdown-links-context'
import { splitFilePathLineSuffix } from '../../../components/markdown/links/markdown-file-path-detection'
import {
  ActionSheetModal,
  type ActionSheetAction
} from '../../../components/sheets/ActionSheetModal'
import { TransientToast, useTransientToast } from '../../../components/feedback/TransientToast'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useClipboardWriter } from '../../../platform/clipboard/clipboard'
import { useFileSharer } from '../../../platform/file-sharing/file-sharer'
import { FileShareRefusedError } from '../../../platform/file-sharing/file-sharer-contract'
import { triggerError, triggerMediumImpact } from '../../../platform/haptics/haptics'
import {
  MobileNativeChatFileLinkMenuContext,
  MobileNativeChatOpenFileContext
} from './mobile-native-chat-open-file-context'
import { MobileNativeChatFileNotShareableError } from './mobile-native-chat-shareable-file'

type Props = {
  onOpenFile?: (pathText: string) => void
  children: ReactNode
}

type How = 'save' | 'share'
type Shown = { pathText: string; busy: How | null; failed?: { how: How; message: string } }

/** Gives the chat its file opener, and a held file link its sheet: open it, save it to the phone,
 *  share it, or copy its path. */
export function MobileNativeChatFileLinkActions({
  onOpenFile,
  children
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const resolveShareableFile = useContext(MobileMarkdownLinksContext)?.resolveShareableFile
  const clipboard = useClipboardWriter()
  const [shown, setShown] = useState<Shown | null>(null)
  const { message, showToast } = useTransientToast()
  const insets = useSafeAreaInsets()
  // The download in flight; closing the sheet drops it so no share sheet opens later.
  const attemptRef = useRef<object | null>(null)
  const sharerRef = useRef(sharer)
  useEffect(() => {
    sharerRef.current = sharer
  })
  const abandon = useCallback(() => {
    if (attemptRef.current) {
      attemptRef.current = null
      sharerRef.current?.cancel()
    }
  }, [])
  useEffect(() => abandon, [abandon])

  const openMenu = useCallback((pathText: string) => {
    triggerMediumImpact()
    setShown({ pathText, busy: null })
  }, [])
  const close = () => {
    abandon()
    setShown(null)
  }

  const path = shown ? splitFilePathLineSuffix(shown.pathText).path : ''
  const name = getRuntimePathBasename(path) || path

  // Save keeps the file on the phone; share hands it to the system share sheet.
  const deliver = (pathText: string, how: How) => {
    if (!sharer || !resolveShareableFile || attemptRef.current) {
      return
    }
    const attempt = {}
    attemptRef.current = attempt
    setShown({ pathText, busy: how })
    void resolveShareableFile(pathText)
      .then((file) => {
        if (attemptRef.current !== attempt) {
          return false
        }
        return how === 'save' ? sharer.save(file) : sharer.share(file).then(() => false)
      })
      .then(
        (saved) => {
          if (attemptRef.current === attempt) {
            attemptRef.current = null
            setShown(null)
            if (saved) {
              showToast(t('chat.fileLinkActions.saved', 'Saved {{name}}', { name }))
            }
          }
        },
        (error: unknown) => {
          // A closed sheet ends quietly: the user backed out of the download.
          if (attemptRef.current !== attempt) {
            return
          }
          attemptRef.current = null
          triggerError()
          setShown({ pathText, busy: null, failed: { how, message: failureMessage(error, how) } })
        }
      )
  }

  const failureMessage = (error: unknown, how: How): string => {
    if (error instanceof FileShareRefusedError) {
      return error.message
    }
    if (error instanceof MobileNativeChatFileNotShareableError) {
      if (error.reason === 'folder') {
        return how === 'share'
          ? t('chat.fileLinkActions.folderShare', 'Folders can’t be shared')
          : t('chat.fileLinkActions.folder', 'Folders can’t be downloaded')
      }
      if (error.reason === 'refused' && error.message.trim()) {
        return error.message
      }
      return t('chat.fileLinkActions.missing', 'This file is no longer there')
    }
    return how === 'share'
      ? t('chat.fileLinkActions.shareFailed', 'Couldn’t share {{name}}', { name })
      : t('chat.fileLinkActions.downloadFailed', 'Couldn’t download {{name}}', { name })
  }

  const actions: ActionSheetAction[] = shown
    ? [
        {
          id: 'open',
          label: t('common.open', 'Open'),
          icon: FileText,
          onPress: () => onOpenFile?.(shown.pathText)
        },
        ...(sharer && resolveShareableFile
          ? [
              {
                id: 'download',
                label: t('chat.fileLinkActions.download', 'Download'),
                icon: Download,
                loading: shown.busy === 'save',
                hint: shown.failed?.how === 'save' ? shown.failed.message : undefined,
                hintLines: 3,
                // Stays up until the file is saved, or to say why it isn't.
                skipAutoClose: true,
                onPress: () => deliver(shown.pathText, 'save')
              },
              {
                id: 'share',
                label: t('files.fileExplorerRowActions.share', 'Share'),
                icon: Share,
                loading: shown.busy === 'share',
                hint: shown.failed?.how === 'share' ? shown.failed.message : undefined,
                hintLines: 3,
                skipAutoClose: true,
                onPress: () => deliver(shown.pathText, 'share')
              }
            ]
          : []),
        {
          id: 'copyPath',
          label: t('session.sheets.copyPath', 'Copy path'),
          icon: Link,
          onPress: () => void clipboard.writeText(path).catch(triggerError)
        }
      ]
    : []

  return (
    <MobileNativeChatOpenFileContext value={onOpenFile}>
      <MobileNativeChatFileLinkMenuContext value={onOpenFile ? openMenu : undefined}>
        {children}
      </MobileNativeChatFileLinkMenuContext>
      <ActionSheetModal visible={shown !== null} title={name} actions={actions} onClose={close} />
      {/* Clears the composer's first row. */}
      <TransientToast message={message} bottomInset={insets.bottom} lift={72} />
    </MobileNativeChatOpenFileContext>
  )
}
