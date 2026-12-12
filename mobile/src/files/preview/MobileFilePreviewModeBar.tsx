import type { ReactNode } from 'react'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'
import {
  MobilePreviewSourceTabs,
  previewSourceSwitchLabels,
  type MobilePreviewMode
} from './documents/MobilePreviewSourceTabs'
import { MobileHtmlPreviewFullScreenButton } from './documents/MobileHtmlPreview'

type Options = {
  preview: MobileFilePreviewResult
  editing: boolean
  /** What an edited HTML file's Preview shows, so full screen matches it. */
  draftContent: string
  mode: MobilePreviewMode
  onModeChange: (mode: MobilePreviewMode) => void
  title: string
  onLeave: () => void
}

/** A workspace file's nav-bar accessory: the Preview / Source switch, ended by HTML's full-screen button; null without a switch. */
export function useMobileFilePreviewModeBar({
  preview,
  editing,
  draftContent,
  mode,
  onModeChange,
  title,
  onLeave
}: Options): ReactNode {
  const t = useMobileTranslation()
  const labels = previewSourceSwitchLabels(preview, editing, t)
  if (!labels || preview.status !== 'ready') {
    return null
  }
  return (
    <MobilePreviewSourceTabs
      mode={mode}
      onModeChange={onModeChange}
      {...labels}
      trailing={
        preview.kind === 'html' && mode === 'preview' ? (
          <MobileHtmlPreviewFullScreenButton
            html={editing ? draftContent : preview.content}
            title={title || t('files.filePreviewScreen.fileTitle', 'File')}
            onLeave={onLeave}
          />
        ) : null
      }
    />
  )
}
