import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, FileText, Link } from 'lucide-react-native'
import { getRuntimePathBasename } from '../../../../../src/shared/file-access/cross-platform-path'
import { MobileMarkdownLinksContext } from '../../../components/markdown/links/mobile-markdown-links-context'
import { splitFilePathLineSuffix } from '../../../components/markdown/links/markdown-file-path-detection'
import {
  ActionSheetModal,
  type ActionSheetAction
} from '../../../components/sheets/ActionSheetModal'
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

type Shown = { pathText: string; downloading: boolean; error: string | null }

/** Gives the chat its file opener, and a held file link its sheet: open it, download it to the phone,
 *  or copy its path. */
export function MobileNativeChatFileLinkActions({
  onOpenFile,
  children
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const sharer = useFileSharer()
  const resolveShareableFile = useContext(MobileMarkdownLinksContext)?.resolveShareableFile
  const clipboard = useClipboardWriter()
  const [shown, setShown] = useState<Shown | null>(null)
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
    setShown({ pathText, downloading: false, error: null })
  }, [])
  const close = () => {
    abandon()
    setShown(null)
  }

  const path = shown ? splitFilePathLineSuffix(shown.pathText).path : ''
  const name = getRuntimePathBasename(path) || path

  const download = (pathText: string) => {
    if (!sharer || !resolveShareableFile || attemptRef.current) {
      return
    }
    const attempt = {}
    attemptRef.current = attempt
    setShown({ pathText, downloading: true, error: null })
    void resolveShareableFile(pathText)
      .then((file) => (attemptRef.current === attempt ? sharer.share(file) : undefined))
      .then(
        () => {
          if (attemptRef.current === attempt) {
            attemptRef.current = null
            setShown(null)
          }
        },
        (error: unknown) => {
          // A closed sheet ends quietly: the user backed out of the download.
          if (attemptRef.current !== attempt) {
            return
          }
          attemptRef.current = null
          triggerError()
          setShown({ pathText, downloading: false, error: downloadErrorMessage(error) })
        }
      )
  }

  const downloadErrorMessage = (error: unknown): string => {
    if (error instanceof FileShareRefusedError) {
      return error.message
    }
    if (error instanceof MobileNativeChatFileNotShareableError) {
      if (error.reason === 'folder') {
        return t('chat.fileLinkActions.folder', 'Folders can’t be downloaded')
      }
      if (error.reason === 'refused' && error.message.trim()) {
        return error.message
      }
      return t('chat.fileLinkActions.missing', 'This file is no longer there')
    }
    return t('chat.fileLinkActions.downloadFailed', 'Couldn’t download {{name}}', { name })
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
                loading: shown.downloading,
                hint: shown.error ?? undefined,
                hintLines: 3,
                // Stays up until the phone's share sheet is, or to say why it isn't.
                skipAutoClose: true,
                onPress: () => download(shown.pathText)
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
    </MobileNativeChatOpenFileContext>
  )
}
