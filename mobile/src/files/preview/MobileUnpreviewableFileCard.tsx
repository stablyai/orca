import { useEffect, useRef, useState } from 'react'
import { Text } from 'react-native'
import { File } from 'lucide-react-native'
import { getRuntimePathBasename } from '../../../../src/shared/file-access/cross-platform-path'
import { MobileStateButton, MobileStateView } from '../../components/feedback/MobileStateView'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useWorkspaceOnPairedHost } from '../../navigation/workspace-execution-host'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { triggerError } from '../../platform/haptics/haptics'
import { useThemedStyles } from '../../theme/themed-styles'
import { isRendererUnavailableReply } from '../../transport/rpc/renderer-unavailable-reply'
import { readMobileFileMediaSize } from '../media/mobile-file-media-download'
import { sourceFileOpenRun } from '../session-documents/mobile-source-file-open-operations'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import type { MobileFilePreviewSource } from './mobile-file-preview-request'
import {
  formatPreviewByteLength,
  type MobileFileUnpreviewableReason
} from './mobile-file-preview-response'
import { sourceKeyForPreview } from './mobile-file-preview-source'
import { filePreviewStylesSheet } from './mobile-file-preview-styles'

const NOTICE_MS = 2000

type Props = {
  file: MobileFilePreviewSource
  reason: MobileFileUnpreviewableReason
  client: MobileFilePreviewRpcSender | null
  title: string
}

function filePath(file: MobileFilePreviewSource): string {
  return file.source === 'terminalArtifact' ? file.absolutePath : file.relativePath
}

// Shown as the host gives it; the phone has no home folder to shorten it against.
function folderOf(path: string): string | null {
  const parent = path.slice(0, path.length - getRuntimePathBasename(path).length)
  const trimmed = parent.replace(/[\\/]+$/, '')
  // A root keeps its separator: "/" and "C:\" name a folder, "" and "C:" do not.
  return trimmed === '' || /^[a-zA-Z]:$/.test(trimmed) ? parent || null : trimmed
}

/** What a preview that can't render a file offers instead: what the file is, and where it can open. */
export function MobileUnpreviewableFileCard({ file, reason, client, title }: Props) {
  const t = useMobileTranslation()
  const locale = useMobileUiLocale()
  const styles = useThemedStyles(filePreviewStylesSheet)
  const clipboard = useClipboardWriter()
  const onPairedHost = useWorkspaceOnPairedHost()
  const path = filePath(file)
  // Grants rotate under the same file; effects key on the file, not the grant.
  const fileKey = sourceKeyForPreview(file)
  const latestFile = useRef(file)
  useEffect(() => {
    latestFile.current = file
  })
  const [size, setSize] = useState<number | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The desktop open in flight; unmount drops it so a late reply shows nothing.
  const desktopAttempt = useRef<object | null>(null)

  useEffect(() => {
    setSize(null)
    if (!client) {
      return undefined
    }
    const controller = new AbortController()
    const current = latestFile.current
    void readMobileFileMediaSize(
      client,
      current.source === 'terminalArtifact'
        ? { source: 'terminalArtifact', artifact: current }
        : { worktreeId: current.worktreeId, relativePath: current.relativePath },
      controller.signal
    ).then((next) => {
      if (!controller.signal.aborted) {
        setSize(next)
      }
    })
    return () => controller.abort()
  }, [client, fileKey])
  useEffect(
    () => () => {
      desktopAttempt.current = null
      if (noticeTimer.current) {
        clearTimeout(noticeTimer.current)
      }
    },
    []
  )

  const showNotice = (message: string) => {
    setNotice(message)
    if (noticeTimer.current) {
      clearTimeout(noticeTimer.current)
    }
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS)
  }
  const copyPath = () => {
    void clipboard.writeText(path).then(
      () => showNotice(t('session.useMarkdownActions.pathCopied', 'Path copied')),
      () => {
        triggerError()
        showNotice(t('components.sourceCopyButton.couldNotCopy', "Couldn't copy"))
      }
    )
  }
  const desktopFile = file.source === 'worktree' && onPairedHost && client ? file : null
  const openOnDesktop = async () => {
    if (!desktopFile || !client || desktopAttempt.current) {
      return
    }
    const attempt = {}
    desktopAttempt.current = attempt
    const opened = await sourceFileOpenRun
      .request(
        client,
        {
          worktree: `id:${desktopFile.worktreeId}`,
          relativePath: desktopFile.relativePath,
          navigation: 'host'
        },
        { timeoutMs: 15_000 }
      )
      .then((reply) => {
        if (isRendererUnavailableReply(reply)) {
          return false
        }
        sourceFileOpenRun.interpret(reply)
        return true
      })
      .catch(() => false)
    if (desktopAttempt.current !== attempt) {
      return
    }
    desktopAttempt.current = null
    showNotice(
      opened
        ? t('files.unpreviewableFile.openedOnDesktop', 'Opened on desktop')
        : t('files.unpreviewableFile.openOnDesktopFailed', "Couldn't open on desktop")
    )
  }

  const folder = folderOf(path)
  const details = [
    reason === 'too_large'
      ? t('files.filePreviewResponse.fileTooLarge', 'File too large for mobile preview')
      : t('files.filePreviewResponse.binaryUnavailable', 'Binary preview unavailable'),
    size === null ? null : formatPreviewByteLength(size, t, locale),
    folder
  ].filter((part): part is string => part !== null)

  return (
    <MobileStateView icon={File} title={title} message={details.join(' · ')}>
      {desktopFile ? (
        <MobileStateButton
          label={t('files.unpreviewableFile.openOnDesktop', 'Open on desktop')}
          onPress={() => void openOnDesktop()}
        />
      ) : null}
      <MobileStateButton label={t('session.sheets.copyPath', 'Copy path')} onPress={copyPath} />
      {notice ? <Text style={styles.stateText}>{notice}</Text> : null}
    </MobileStateView>
  )
}
