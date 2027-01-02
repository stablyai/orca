import { useCallback, useEffect, useRef, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { Text, View } from 'react-native'
import { onPageAppInactive } from '../../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'
import { useDocumentOpener } from '../../platform/document-viewing/document-opener'
import {
  DocumentHostOutdatedError,
  DocumentOpenRefusedError,
  type DocumentKind
} from '../../platform/document-viewing/document-opener-contract'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import type { MobileWorktreeFileMedia } from './mobile-file-media'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { MobileLoadErrorState, MobileStateButton } from '../../components/feedback/MobileStateView'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { OpensOverHome } from '../../components/feedback/OpensOverHome'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { useOpenOverHome } from '../../navigation/open-beside'

type State =
  | { status: 'opening' }
  | { status: 'idle' }
  | { status: 'failed'; message: string; retryable: boolean; hostOutdated: boolean }

type Copy = {
  updateRequired: string
  needsNewerOrca: string
  opening: string
  open: string
}

function useDocumentCopy(kind: DocumentKind): Copy {
  const t = useMobileTranslation()
  return kind === 'pdf'
    ? {
        updateRequired: t('files.pdfPreview.updateRequired', 'Update Orca Mobile to open PDFs'),
        needsNewerOrca: t('files.pdfPreview.needsNewerOrca', 'Opening PDFs needs a newer version.'),
        opening: t('files.pdfPreview.opening', 'Opening PDF...'),
        open: t('files.pdfPreview.open', 'Open PDF')
      }
    : {
        updateRequired: t(
          'files.documentPreview.updateRequired',
          'Update Orca Mobile to open Office documents'
        ),
        needsNewerOrca: t(
          'files.documentPreview.needsNewerOrca',
          'Opening Office documents needs a newer version.'
        ),
        opening: t('files.documentPreview.opening', 'Opening document...'),
        open: t('files.documentPreview.open', 'Open document')
      }
}

function openFailedCopy(kind: DocumentKind): string {
  return kind === 'pdf'
    ? translate('files.pdfPreview.openFailed', 'Unable to open this PDF')
    : translate('files.documentPreview.openFailed', 'Unable to open this document')
}

// The shell downloads the file and shows it in Quick Look (iOS) or the system viewer (Android).
export function MobileDocumentPreview({
  media,
  kind
}: {
  /** A workspace file, or a chat attachment in the host's attachment store. */
  media: Pick<MobileWorktreeFileMedia, 'worktreeId' | 'relativePath'> | { attachmentPath: string }
  kind: DocumentKind
}) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const copy = useDocumentCopy(kind)
  const opener = useDocumentOpener(kind)
  const openOverHome = useOpenOverHome()
  const [state, setState] = useState<State>({ status: 'idle' })
  const stopPending = useRef<(() => void) | null>(null)
  // Open only on a tap: this also mounts on hidden screens and after reconnects, where a viewer must not appear.
  const open = () => {
    if (!opener) {
      return
    }
    stopPending.current?.()
    let pending = true
    const settle = (next: State) => {
      if (pending) {
        pending = false
        setState(next)
      }
    }
    stopPending.current = () => {
      if (pending) {
        opener.cancel()
      }
      settle({ status: 'idle' })
    }
    setState({ status: 'opening' })
    opener
      .open(
        'attachmentPath' in media
          ? { attachmentPath: media.attachmentPath }
          : { worktreeId: media.worktreeId, relativePath: media.relativePath }
      )
      .then(
        () => settle({ status: 'idle' }),
        (error: unknown) =>
          settle({
            status: 'failed',
            message: error instanceof Error ? error.message : openFailedCopy(kind),
            retryable: !(error instanceof DocumentOpenRefusedError),
            hostOutdated: error instanceof DocumentHostOutdatedError
          })
      )
  }
  // Hidden stack screens stay mounted, so blur, unmount and app backgrounding stop an open still downloading.
  useFocusEffect(useCallback(() => () => stopPending.current?.(), []))
  useEffect(() => onPageAppInactive(() => stopPending.current?.()), [])
  if (!opener && openOverHome) {
    return <OpensOverHome onOpen={openOverHome} />
  }
  if (!opener) {
    return (
      <View style={styles.state}>
        <Text style={styles.stateText}>{copy.updateRequired}</Text>
      </View>
    )
  }
  if (state.status === 'failed' && state.hostOutdated) {
    return <HostUpdateNotice variant="screen" feature={copy.needsNewerOrca} />
  }
  if (state.status === 'failed') {
    return <MobileLoadErrorState error={state.message} onRetry={state.retryable ? open : null} />
  }
  if (state.status === 'opening') {
    return (
      <WaitSpinner style={styles.state}>
        <Text style={styles.stateText}>{copy.opening}</Text>
      </WaitSpinner>
    )
  }
  return (
    <View style={styles.state}>
      <MobileStateButton label={copy.open} onPress={open} />
    </View>
  )
}
