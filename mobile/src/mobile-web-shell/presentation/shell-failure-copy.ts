import type { Translate } from '../../i18n/mobile-i18n'
import type {
  MobileWebShellFailureCause,
  MobileWebShellSessionState
} from '../session/mobile-web-shell-session-contract'

export function failureMessage(reason: MobileWebShellFailureCause, t: Translate): string {
  switch (reason) {
    case 'isolation-unavailable':
      return t(
        'webShell.shellStateScreen.isolationUnavailable',
        "This device's WebView is too old to open the workspace safely."
      )
    case 'download-failed':
      return t(
        'webShell.shellStateScreen.downloadFailed',
        'The latest app could not be downloaded from this host.'
      )
    case 'host-profile-unreadable':
      return t(
        'webShell.shellStateScreen.hostProfileUnreadable',
        'Could not read this host on your device. Try again.'
      )
    case 'status-unreadable':
      return t(
        'webShell.shellStateScreen.statusUnreadable',
        "Could not read this host's status. Go back and reopen it."
      )
    case 'render-process-gone':
      return t('webShell.shellStateScreen.renderProcessGone', 'The workspace stopped responding.')
    case 'generation-unreadable':
    case 'document-load-failed':
    case 'page-fault':
      return t(
        'webShell.shellStateScreen.documentLoadFailed',
        'The downloaded app could not be opened.'
      )
  }
}

export function openFailureDetail(
  state: Extract<MobileWebShellSessionState, { kind: 'failed' }>,
  t: Translate
): string | null {
  if (state.sameBuildFailed) {
    return t(
      'webShell.shellStateScreen.sameBuildFailed',
      'Your computer is still serving the same app build. Update Orca on your computer or check diagnostics.'
    )
  }
  if (state.reason === 'generation-unreadable') {
    return t(
      'webShell.shellStateScreen.generationUnreadableDetail',
      'The cached app files could not be read.'
    )
  }
  if (state.reason === 'page-fault') {
    return t(
      'webShell.shellStateScreen.pageFaultDetail',
      'The app ran into an error while opening.'
    )
  }
  if (state.detailKind === 'document-load-deadline') {
    return t(
      'webShell.shellStateScreen.documentLoadTimeoutDetail',
      'The app took too long to load.'
    )
  }
  if (state.detailKind === 'page-ready-deadline') {
    return t(
      'webShell.shellStateScreen.pageReadyTimeoutDetail',
      'The app loaded, but did not finish starting.'
    )
  }
  if (state.reason === 'document-load-failed') {
    return t('webShell.shellStateScreen.documentLoadFailedDetail', 'The page could not be loaded.')
  }
  return null
}
