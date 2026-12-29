import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

type LocalFileManager = 'finder' | 'file-explorer' | 'file-manager'

export function getLocalFileManager(userAgent?: string): LocalFileManager {
  const resolvedUserAgent =
    userAgent ?? (typeof navigator === 'undefined' ? '' : navigator.userAgent)
  if (resolvedUserAgent.includes('Mac')) {
    return 'finder'
  }
  if (resolvedUserAgent.includes('Windows')) {
    return 'file-explorer'
  }
  return 'file-manager'
}

export function getLocalFileManagerLabel(userAgent?: string): string {
  switch (getLocalFileManager(userAgent)) {
    case 'finder':
      return translate('auto.lib.local.file.manager.label.eb052ab0f6', 'Finder')
    case 'file-explorer':
      return translate('auto.lib.local.file.manager.label.f2aa906c95', 'File Explorer')
    case 'file-manager':
      return translate('auto.lib.local.file.manager.label.8247848395', 'File Manager')
  }
}

/** Menu label for opening a folder window directly in the OS file manager. */
export function getOpenInFileManagerLabel(t: Translate = translate, userAgent?: string): string {
  switch (getLocalFileManager(userAgent)) {
    case 'finder':
      return t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.openInFinder',
        'Open in Finder'
      )
    case 'file-explorer':
      return t('auto.components.right.sidebar.SourceControl.cc05b2d088', 'Open in File Explorer')
    case 'file-manager':
      return t('auto.components.terminal.pane.TerminalLinkActionPopover.openFolder', 'Open folder')
  }
}

/** Button label for revealing a local path, keyed by `process.platform`. */
export function getShowInFileManagerLabel(platform: string, t: Translate = translate): string {
  if (platform === 'darwin') {
    return t('auto.components.settings.CliSection.6f894ef9c2', 'Show in Finder')
  }
  if (platform === 'win32') {
    return t('auto.components.settings.CliSection.cbe55e4d48', 'Show in Explorer')
  }
  return t('auto.components.settings.CliSection.71e5d9feae', 'Show in file manager')
}
