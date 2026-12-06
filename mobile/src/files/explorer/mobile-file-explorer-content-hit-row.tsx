import { searchMatchLineParts } from '../../../../src/shared/file-search/search-match-line-parts'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListSection } from '../../ui/components/ListSection'
import { Text } from '../../ui/components/Text'
import { MotionSurface, Pressable } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { ContentHitNode } from './file-tree'

/** The label over hits inside files, under the name matches. */
export function MobileFileExplorerContentSection() {
  const t = useMobileTranslation()
  return (
    <ListSection variant="plain" header={t('files.fileExplorerPanel.inFiles', 'In files')}>
      {[]}
    </ListSection>
  )
}

/** One matched line, under its file's row: tapping opens the file at that line. */
export function MobileFileExplorerContentHitRow(props: {
  item: ContentHitNode
  onOpen: (relativePath: string, name: string, at: { line: number; column: number }) => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const { item, onOpen } = props
  const parts = searchMatchLineParts(item)
  return (
    <Pressable
      onPress={() => onOpen(item.relativePath, item.name, { line: item.line, column: item.column })}
      accessibilityRole="button"
      accessibilityLabel={t('files.fileExplorerRow.openAtLine', 'Open {{name}} at line {{line}}', {
        name: item.name,
        line: item.line
      })}
    >
      {({ pressed }) => (
        // Lined up with the file name above it: the 16 inset, the 40 tile and its 12 gap.
        <MotionSurface
          className="min-h-11 flex-row items-center gap-2 py-3 pr-4 pl-17"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          <Text variant="mono" tone="muted" className="min-w-7">
            {item.line}
          </Text>
          <Text variant="mono" tone="muted" numberOfLines={1} className="min-w-0 flex-1">
            {parts.before}
            <Text variant="mono" weight="bold">
              {parts.match}
            </Text>
            {parts.after}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
