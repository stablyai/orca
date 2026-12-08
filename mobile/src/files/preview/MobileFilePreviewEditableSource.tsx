import { useEffect, useState } from 'react'
import { Text } from '../../ui/components/Text'
import { TextInput, View } from '../../ui/primitives'
import type { MobileFilePreviewLineColumn } from './mobile-file-preview-line-column'
import { textOffsetForLineColumn } from './mobile-file-preview-line-column'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

type Props = {
  title: string
  draftContent: string
  lineColumn: MobileFilePreviewLineColumn | null
  saveError?: string
  onDraftChange: (content: string) => void
}

export function MobileFilePreviewEditableSource({
  title,
  draftContent,
  lineColumn,
  saveError,
  onDraftChange
}: Props) {
  const t = useMobileTranslation()
  const selectionTargetKey = lineColumn
    ? `${title}:${lineColumn.line}:${lineColumn.column ?? ''}`
    : ''
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null)
  const [revealedTargetKey, setRevealedTargetKey] = useState('')

  // Reveal the requested position once; subsequent cursor movement owns selection.
  useEffect(() => {
    if (!lineColumn || !selectionTargetKey || revealedTargetKey === selectionTargetKey) {
      return
    }
    const offset = textOffsetForLineColumn(draftContent, lineColumn)
    const initialSelection = { start: offset, end: offset }
    setSelection(initialSelection)
    setRevealedTargetKey(selectionTargetKey)
  }, [draftContent, lineColumn, revealedTargetKey, selectionTargetKey])

  return (
    <View className="flex-1 bg-background p-4">
      {saveError ? (
        <Text variant="footnote" tone="danger" className="mb-2">
          {saveError}
        </Text>
      ) : null}
      {/* Body size, not mono 13: iOS zooms the page when a field under 16 takes focus. */}
      <TextInput
        className="flex-1 p-0 font-mono text-body text-foreground"
        value={draftContent}
        onChangeText={onDraftChange}
        multiline
        textAlignVertical="top"
        autoCapitalize="none"
        autoCorrect={false}
        selection={selection ?? undefined}
        onSelectionChange={() => setSelection(null)}
        accessibilityLabel={t('files.filePreviewEditableSource.editorLabel', '{{title}} editor', {
          title
        })}
      />
    </View>
  )
}
