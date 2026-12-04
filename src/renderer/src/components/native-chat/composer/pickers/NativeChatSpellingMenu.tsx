import { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatSpellingFix } from '../editor/use-native-chat-spelling-fix'
import { PickerListbox, PickerOptionButton, PickerStatus } from './NativeChatPickerParts'

/** The spellchecker's suggestions for the word the fix-spelling shortcut selected. */
export function NativeChatSpellingMenu({
  fix,
  listboxId,
  onChoose,
  onHover
}: {
  fix: NativeChatSpellingFix
  listboxId: string
  onChoose: (suggestion: string) => void
  onHover: (index: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeItemRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [fix.active])

  return (
    <PickerListbox id={listboxId}>
      {fix.suggestions.length === 0 ? (
        <PickerStatus>
          {t('components.native-chat.spelling.noSuggestions', 'No spelling suggestions')}
        </PickerStatus>
      ) : (
        fix.suggestions.map((suggestion, index) => (
          <PickerOptionButton
            key={suggestion}
            id={`${listboxId}-option-${index}`}
            selected={index === fix.active}
            activeItemRef={activeItemRef}
            onChoose={() => onChoose(suggestion)}
            onHover={() => onHover(index)}
          >
            {suggestion}
          </PickerOptionButton>
        ))
      )}
    </PickerListbox>
  )
}
