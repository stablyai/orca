import { useState } from 'react'
import { View } from 'react-native'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { MobileSourceCopyButton } from '../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { MobileFilePreviewLineColumn } from '../preview/mobile-file-preview-line-column'
import { filePreviewStylesSheet } from '../preview/mobile-file-preview-styles'
import { useThemedStyles } from '../../theme/themed-styles'

export type MarkdownPreviewMode = 'preview' | 'source'

/** A line target opens the source; a new file or line target resets any manual pick. */
export function useMarkdownPreviewMode(
  relativePath: string,
  target: MobileFilePreviewLineColumn | null
) {
  const targetKey = JSON.stringify([relativePath, target?.line, target?.column])
  const initialMode = target ? 'source' : 'preview'
  const [mode, setMode] = useState<MarkdownPreviewMode>(initialMode)
  const [previousTargetKey, setPreviousTargetKey] = useState(targetKey)
  if (targetKey !== previousTargetKey) {
    setPreviousTargetKey(targetKey)
    setMode(initialMode)
  }
  return [mode, setMode] as const
}

type Props = {
  mode: MarkdownPreviewMode
  onModeChange: (mode: MarkdownPreviewMode) => void
  relativePath: string
  content: string
  truncated: boolean
}

export function MobileMarkdownPreviewModeBar({
  mode,
  onModeChange,
  relativePath,
  content,
  truncated
}: Props) {
  const styles = useThemedStyles(filePreviewStylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.modeBar}>
      <MobileSegmentedControl
        segments={[
          {
            value: 'preview',
            label: t('files.fileMarkdownPreview.previewMode', 'Preview'),
            accessibilityLabel: t(
              'files.fileMarkdownPreview.viewPreview',
              'View rendered Markdown preview'
            )
          },
          {
            value: 'source',
            label: t('files.fileMarkdownPreview.sourceMode', 'Source'),
            accessibilityLabel: t('files.fileMarkdownPreview.viewSource', 'View Markdown source')
          }
        ]}
        selected={mode}
        onSelect={onModeChange}
        testIDPrefix="markdown-preview-mode-"
        style={styles.modeSwitch}
      />
      <MobileSourceCopyButton
        key={relativePath}
        text={content}
        partial={truncated}
        accessibilityLabel={
          truncated
            ? t('files.fileMarkdownPreview.copyLoadedSource', 'Copy loaded Markdown source')
            : t('files.fileMarkdownPreview.copySource', 'Copy Markdown source')
        }
      />
    </View>
  )
}
