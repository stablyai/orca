import { useState } from 'react'
import { View } from 'react-native'
import { MobileSegmentedControl } from '../../../components/controls/MobileSegmentedControl'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import {
  textKindForPreviewPath,
  type MobileFilePreviewResult
} from '../mobile-file-preview-response'
import { filePreviewStylesSheet } from '../mobile-file-preview-styles'
import { useThemedStyles } from '../../../theme/themed-styles'

export type MobilePreviewMode = 'preview' | 'source'

/** A line target opens the source; a new file or line target resets any manual pick. */
export function usePreviewSourceMode(relativePath: string, initialLine: number | undefined) {
  const [mode, setMode] = useState<MobilePreviewMode>(() => (initialLine ? 'source' : 'preview'))
  const [previousRelativePath, setPreviousRelativePath] = useState(relativePath)
  const [previousInitialLine, setPreviousInitialLine] = useState(initialLine)
  // Switch modes before paint for a new file or line target; do not flash the previous manual mode.
  if (relativePath !== previousRelativePath || initialLine !== previousInitialLine) {
    setPreviousRelativePath(relativePath)
    setPreviousInitialLine(initialLine)
    setMode(initialLine ? 'source' : 'preview')
  }
  return [mode, setMode] as const
}

/** What the switch turns between: Markdown (not while editing), and whole HTML or SVG files. */
function switchedKind(preview: MobileFilePreviewResult, editing: boolean, path?: string) {
  if (preview.status === 'loading') {
    // By its name until it is read, so the page does not move down as the file arrives.
    return path === undefined ? null : textKindForPreviewPath(path)
  }
  if (preview.status !== 'ready' || preview.kind === 'media' || preview.kind === 'image') {
    return null
  }
  return (preview.kind === 'markdown' ? editing : preview.truncated) ? null : preview.kind
}

/** The switch's spoken names, for a preview that has one. */
export function previewSourceSwitchLabels(
  preview: MobileFilePreviewResult,
  editing: boolean,
  t: Translate,
  path?: string
): Pick<Props, 'previewLabel' | 'sourceLabel'> | null {
  const kind = switchedKind(preview, editing, path)
  if (kind === 'markdown') {
    return {
      previewLabel: t('files.fileMarkdownPreview.viewPreview', 'View rendered Markdown preview'),
      sourceLabel: t('files.fileMarkdownPreview.viewSource', 'View Markdown source')
    }
  }
  if (kind === 'html') {
    return {
      previewLabel: t('components.htmlPreview.previewRenderedHtml', 'Preview rendered HTML'),
      sourceLabel: t('components.htmlPreview.viewHtmlSource', 'View HTML source')
    }
  }
  if (kind === 'svg') {
    return {
      previewLabel: t('components.svgPreview.previewDrawing', 'Preview drawing'),
      sourceLabel: t('components.svgPreview.viewSource', 'View SVG source')
    }
  }
  return null
}

type Props = {
  mode: MobilePreviewMode
  onModeChange: (mode: MobilePreviewMode) => void
  previewLabel: string
  sourceLabel: string
}

/** The one Preview / Source switch for Markdown, HTML and SVG, under the preview's nav bar. */
export function MobilePreviewSourceTabs({ mode, onModeChange, previewLabel, sourceLabel }: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.modeBar}>
      <MobileSegmentedControl
        segments={[
          {
            value: 'preview',
            label: t('files.fileMarkdownPreview.previewMode', 'Preview'),
            accessibilityLabel: previewLabel
          },
          {
            value: 'source',
            label: t('files.fileMarkdownPreview.sourceMode', 'Source'),
            accessibilityLabel: sourceLabel
          }
        ]}
        selected={mode}
        onSelect={onModeChange}
        fill
        tabs
        style={styles.modeSwitch}
      />
    </View>
  )
}
